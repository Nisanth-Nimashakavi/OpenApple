'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const runFile = promisify(execFile);
const { nativeAdapter, WindowsSession } = require('./platforms.cjs');
const terminalClass =
  /^(kitty|alacritty|ghostty|com\.mitchellh\.ghostty|wezterm|org\.wezfurlong\.wezterm|foot|xterm|gnome-terminal|org\.gnome\.terminal|konsole|org\.kde\.konsole|xfce4-terminal|mate-terminal|kgx|org\.gnome\.console|ptyxis|org\.gnome\.ptyxis|terminal|iterm2|windowsterminal|powershell|pwsh|cmd|mintty|conhost|wezterm-gui)$/;
const AGENT_NAMES = {
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
  agy: 'AGY',
  antigravity: 'AGY',
};

// Kitty answered and its active pane is not an agent: never guess from other tabs.
const NO_AGENT = Symbol('no agent in the active pane');

function matchAgentName(name, args = '') {
  const comm = (name || '').toLowerCase();
  if (AGENT_NAMES[comm]) return AGENT_NAMES[comm];
  const parts = (args || '').trim().split(/\s+/);
  const bin = parts[0]?.split('/').at(-1)?.toLowerCase();
  if (bin && AGENT_NAMES[bin]) return AGENT_NAMES[bin];
  if (comm === 'node' || bin === 'node') {
    // Gemini CLI restarts itself with Node flags before its script path.
    const script = parts.slice(1).find((part) => !part.startsWith('-'));
    const entry = script?.split('/').at(-1)?.replace(/\.js$/, '').toLowerCase();
    if (entry && AGENT_NAMES[entry]) return AGENT_NAMES[entry];
  }
  if (/\/claude\/versions\/[^/\s]+/.test(args || '')) return 'Claude';
  return null;
}

// Agents lead the title with one of these (Codex uses the braille spinner); shells do not.
const CLAUDE_GLYPH = /^[✢✳✶✻✽]\s/u;
const GEMINI_GLYPH = /^[◇✦✋]\s/u;
const STATUS_GLYPH = /^[✢✳✶✻✽◇✦✋\u2800-\u28ff]\s/u;

// Agent CLIs animate a leading status glyph (spinner, ✳) in the terminal title while
// they work, so compare titles without it; a different tab or chat still mismatches.
// Gemini CLI also puts a status word first: "◇  Ready (project)", "✦  Working… (project)".
function stableTitle(title) {
  return (title || '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^(Ready|Working…)\s+(?=\()/, '')
    .trim();
}
function luaRequired(output) {
  return /dispatch in lua|hl\.dispatch/i.test(output || '');
}
// Render a flat table of numbers, booleans and window addresses as a Lua literal.
function lua(fields) {
  const entries = Object.entries(fields).map(([key, value]) => {
    if (typeof value === 'number' && Number.isFinite(value)) return `${key}=${Math.round(value)}`;
    if (typeof value === 'boolean') return `${key}=${value}`;
    if (typeof value === 'string' && /^[a-z]+:0x[0-9a-f]+$|^[a-z]+$/i.test(value))
      return `${key}="${value}"`;
    throw new Error(`Unsafe Hyprland dispatcher argument: ${key}`);
  });
  return `{${entries.join(', ')}}`;
}
function terminalAgents(pid, processText) {
  const children = new Map();
  for (const line of processText.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (!match) continue;
    const parent = Number(match[2]);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push({
      pid: Number(match[1]),
      name: match[3],
      tty: match[4],
      stat: match[5],
      args: match[6],
    });
  }
  const entries = [],
    foreground = [],
    terminals = new Set(),
    visited = new Set();
  const visit = (parent, insideAgent = false) => {
    if (visited.has(parent)) return;
    visited.add(parent);
    for (const child of children.get(parent) || []) {
      // A pty opened by an agent for its own commands is not another tab.
      if (child.tty !== '?' && !insideAgent) terminals.add(child.tty);
      const agent = matchAgentName(child.name, child.args);
      if (agent && child.tty !== '?' && child.stat.includes('+'))
        entries.push({ agent, pid: child.pid, tty: child.tty, args: child.args });
      if (child.tty !== '?' && child.stat.includes('+')) foreground.push(child);
      visit(child.pid, insideAgent || !!agent);
    }
  };
  visit(pid);
  const busy = new Set(entries.map((entry) => entry.tty));
  const others = foreground.filter((child) => !busy.has(child.tty));
  return { entries, terminals, others };
}

// An agent on another machine, in tmux or in a container is not among the processes here, but its
// title comes through.
const elsewhere = ({ args }) =>
  /^(\S*\/)?(ssh|mosh|mosh-client|et|tmux|screen|zellij|docker|podman|kubectl|distrobox|toolbox|lxc|incus|flatpak-spawn)(\s|$)/.test(
    args,
  );

function terminalAgent(pid, processText, originalSelection = false) {
  const { entries, terminals } = terminalAgents(pid, processText);
  const agents = new Set(entries.map((entry) => entry.agent));
  if (originalSelection) return [...agents][0] || null;
  return terminals.size === 1 && agents.size === 1 ? [...agents][0] : null;
}

function agentFor(window) {
  const app = (window.class || '').toLowerCase();
  const title = window.title || '';
  if (!terminalClass.test(app)) return null;
  // macOS says which tab this is, so its agent is known and the title need not tell.
  if (window.tty) return AGENT_NAMES[window.agent] || null;
  // Windows reports the agent process it found, if it is sure. A title may only mention another.
  if (AGENT_NAMES[window.agent]) return AGENT_NAMES[window.agent];
  // A shell in ~/claude-app or an editor on CLAUDE.md only mentions the name.
  const match = title.match(
    /(?<![\w.~/\\-])(?:@[\w-]+\/)?(Codex|Claude|Gemini|AGY|Antigravity)(?:-(?:code|cli))?(?![\w/\\-]|\.\w)/i,
  );
  if (!match) return null;
  // "✳ Fix the Codex adapter" is Claude working on something about Codex.
  if (CLAUDE_GLYPH.test(title)) return 'Claude';
  if (GEMINI_GLYPH.test(title)) return 'Gemini';
  return /^(agy|antigravity)$/i.test(match[1])
    ? 'AGY'
    : match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
}

// Default shortcuts for the next tab; without one, only the visible tab can be opened. Kitty keeps
// the keys to itself, while the others pass them on to the program when there is only one tab.
const NEXT_TAB = [
  [/^kitty$/, ['ctrl', 'shift', 'Right']],
  [
    /^(gnome-terminal(-server)?|org\.gnome\.terminal|xfce4-terminal|mate-terminal|kgx|org\.gnome\.console|ptyxis|org\.gnome\.ptyxis)$/,
    ['ctrl', 'Next'],
  ],
];
// These have no way to bring back a title that was replaced.
const forgetsTitles = (window) => /ghostty|wezterm/i.test(window.class);
// WezTerm puts the tab's number, as in "[2/3] ", in front of the title that the agent set.
const ownTitle = ({ class: app, title }) =>
  /wezterm/i.test(app) ? title.replace(/^(\[Z\] )?(\[\d+\/\d+\] )?/, '') : title;
const tabMark = () => `OpenApple ${Math.random().toString(36).slice(2, 8)}`;
// The process, its parent, and so on upward.
function ancestors(pid, processText) {
  const rows = new Map();
  for (const line of processText.split('\n')) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.*?)\s+(\?+|pts\/\d+|tty\S*)\s/);
    if (match) rows.set(Number(match[1]), { parent: Number(match[2]), tty: match[4] });
  }
  const line = [];
  for (let id = pid; rows.has(id) && !line.some((entry) => entry.pid === id); ) {
    line.push({ pid: id, tty: rows.get(id).tty });
    id = rows.get(id).parent;
  }
  return line;
}

class ChatDelivery {
  constructor({
    run = runFile,
    platform = process.platform,
    environment = process.env,
    statTty,
    readCwd,
    writeTty,
    readEnvironment,
    submitDelay = 300,
  } = {}) {
    this.submitDelay = submitDelay;
    this.run = run;
    this.platform = platform;
    this.environment = environment;
    this.statTty =
      statTty ||
      ((tty) => {
        try {
          return fs.statSync(path.join('/dev', tty)).mtimeMs;
        } catch {
          return 0;
        }
      });
    const write = (tty, text) => {
      // Non-blocking, because a paused terminal would otherwise hang the desktop.
      const { O_WRONLY, O_NOCTTY, O_NONBLOCK } = fs.constants;
      const file = fs.openSync(path.join('/dev', tty), O_WRONLY | O_NOCTTY | O_NONBLOCK);
      try {
        fs.writeSync(file, text);
      } finally {
        fs.closeSync(file);
      }
    };
    // Tests with pretend processes must not reach a real terminal.
    this.writeTty = writeTty || (run === runFile ? write : null);
    this.readEnvironment =
      readEnvironment ||
      ((pid) => {
        try {
          return fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
        } catch {
          return '';
        }
      });
    this.readCwd =
      readCwd ||
      ((pid) => {
        try {
          return fs.readlinkSync(`/proc/${pid}/cwd`);
        } catch {
          return '';
        }
      });
    this.adapter = nativeAdapter(
      platform,
      environment,
      this.command.bind(this),
      platform === 'win32' && run === runFile ? new WindowsSession() : null,
    );
  }
  get supported() {
    return (
      !!this.adapter ||
      (this.platform === 'linux' && !!this.environment.HYPRLAND_INSTANCE_SIGNATURE)
    );
  }
  // Whether a window's process tree can tell which agent runs in it.
  get readsProcesses() {
    return this.supported && (!this.adapter || !!this.adapter.processes);
  }
  async command(command, args, timeout = 2000) {
    const result = await this.run(command, args, {
      encoding: 'utf8',
      timeout,
      maxBuffer: 2 * 1024 * 1024,
    });
    return result.stdout;
  }
  // One line per process: id, parent, name, tty, state, command.
  async processes() {
    const list = () => this.command('ps', ['-eo', 'pid=,ppid=,comm=,tty=,stat=,args=']);
    // Without it, titles still tell most agents apart.
    const output = await list()
      .catch(list)
      .catch(() => '');
    if (this.platform !== 'darwin') return output;
    // There, a name is a path that may be cut off or contain spaces, and "no tty" is "??".
    return output.replace(
      /^\s*(\d+)\s+(\d+)\s+.*?\s+(\?\?|tty\w+|console)\s+(\S+)\s+(.*)$/gm,
      (_, pid, parent, tty, stat, args) =>
        `${pid} ${parent} - ${tty === '??' ? '?' : tty} ${stat} ${args}`,
    );
  }
  // Names the agent in every tab whose tty is known.
  async identify(windows) {
    if (!windows.some((window) => window?.tty)) return windows;
    // The whole system, because tabs that iTerm2 restores are no longer its own processes.
    const processes = await this.processes();
    const { entries, others } = terminalAgents(0, processes);
    return windows.map((window) => {
      if (!window?.tty) return window;
      const here = ({ tty }) => tty === window.tty;
      const remote = !processes || others.some((process) => here(process) && elsewhere(process));
      const agent = entries.find(here)?.agent || (remote && agentFor({ ...window, tty: '' })) || '';
      return { ...window, agent: agent.toLowerCase() };
    });
  }
  async active() {
    if (!this.supported) return null;
    return this.adapter
      ? (await this.identify([await this.adapter.active()]))[0]
      : JSON.parse(await this.command('hyprctl', ['-j', 'activewindow']));
  }
  async windows() {
    return this.adapter
      ? this.identify(await this.adapter.list())
      : JSON.parse(await this.command('hyprctl', ['-j', 'clients']));
  }
  target(window, agent = agentFor(window), allowUnknown = false) {
    if (
      (!agent && !allowUnknown) ||
      !window.address ||
      !window.pid ||
      window.hidden ||
      !window.mapped
    )
      return null;
    return {
      agent,
      title: window.title,
      address: window.address,
      pid: window.pid,
      class: window.class,
      ...(window.tty && { tty: window.tty }),
      label: `${agent || 'Terminal'} · ${window.title || window.class}`,
    };
  }
  kittySocketFor(pid, processText = '') {
    // This describes the Kitty that OpenApple was started from, which may not be this one.
    const { KITTY_LISTEN_ON: inherited, KITTY_PID: owner } = this.environment;
    if (inherited && (!owner || Number(owner) === pid)) return inherited;
    for (const line of processText.split('\n')) {
      const match = line.match(/^\s*(\d+)\s+\d+\s+\S+\s+\S+\s+\S+\s*(.*)$/);
      if (match && Number(match[1]) === pid) {
        const listen = match[2].match(/--listen-on(?:=|\s+)(unix:\S+)/);
        if (listen) return listen[1];
      }
    }
    const dirs = [this.environment.XDG_RUNTIME_DIR, os.tmpdir()].filter(Boolean);
    const pattern = new RegExp(`kitty.*-${pid}(?:\\.sock)?$`);
    for (const dir of dirs) {
      try {
        for (const name of fs.readdirSync(dir)) {
          const full = path.join(dir, name);
          if (pattern.test(name) && fs.statSync(full).isSocket()) return `unix:${full}`;
        }
      } catch {}
    }
    return null;
  }
  // Runs a Kitty remote control command; null when Kitty does not allow it.
  async kittyRemote(window, processText, ...args) {
    if (!/^kitty$/.test((window.class || '').toLowerCase())) return null;
    const socket = this.kittySocketFor(window.pid, processText);
    if (!socket) return null;
    try {
      return await this.command('kitten', ['@', '--to', socket, ...args], 1000);
    } catch (error) {
      if (error?.code !== 'ENOENT') return null;
      return this.command('kitty', ['@', '--to', socket, ...args], 1000).catch(() => null);
    }
  }
  // The agent that a title names, and whether that is sure: "Compare Claude and Codex" may be the
  // title of either, or of a tab that belongs to neither.
  named(window, processes) {
    const agent = agentFor(window);
    const title = window.title || '';
    if (!agent || window.tty || CLAUDE_GLYPH.test(title) || GEMINI_GLYPH.test(title))
      return { agent, sure: !!agent };
    const { entries, terminals, others } = terminalAgents(window.pid, processes);
    const running = new Set(entries.map((entry) => entry.agent));
    if (!running.size || (others.some(elsewhere) && !running.has(agent)))
      return { agent, sure: true };
    if (running.size === 1 && (terminals.size === 1 || running.has(agent)))
      return { agent: [...running][0], sure: true };
    return { agent: running.has(agent) ? agent : null, sure: false };
  }
  async kittyTabAgent(window, processText = '') {
    const output = await this.kittyRemote(window, processText, 'ls');
    if (output === null) return null;
    let osWindows;
    try {
      osWindows = JSON.parse(output);
    } catch {
      return null;
    }
    if (!Array.isArray(osWindows) || !osWindows.length) return null;
    const title = stableTitle(window.title);
    const activeTabOf = (osw) =>
      (osw?.tabs || []).find((tab) => tab.is_focused || tab.is_active) || (osw?.tabs || [])[0];
    const activePaneOf = (tab) =>
      (tab?.windows || []).find((pane) => pane.is_focused || pane.is_active) ||
      (tab?.windows || [])[0];
    // One Kitty can own several windows, and the focused one may not be the one in question.
    const titled = osWindows.filter((osw) => {
      const tab = activeTabOf(osw);
      return (
        title &&
        [tab?.title, activePaneOf(tab)?.title].some((other) => stableTitle(other) === title)
      );
    });
    const osWindow =
      titled.find((osw) => osw.is_focused) ||
      titled[0] ||
      osWindows.find((osw) => osw.is_focused) ||
      osWindows.find((osw) => osw.is_active) ||
      osWindows.find((osw) => osw.last_focused) ||
      (osWindows.length === 1 ? osWindows[0] : null);
    const pane = activePaneOf(activeTabOf(osWindow));
    if (!pane) return null;
    for (const proc of pane.foreground_processes || []) {
      const cmdline = Array.isArray(proc.cmdline) ? proc.cmdline : [];
      const bin = cmdline[0]?.split('/').at(-1) || '';
      const agent = matchAgentName(bin, cmdline.join(' '));
      if (agent) return agent;
    }
    return NO_AGENT;
  }
  // Shells title a tab with its folder, user@host, or the command it is running.
  shownShell(title, others) {
    if (/^(~|\/|\.\.|…|[\w.-]+@[\w.-]+)|^(ba|z|fi|da|k|tc|c|nu)?sh$|^nu$/.test(title)) return true;
    return others.some(({ pid, name, args }) => {
      const command = args.replace(/^\S*\//, '');
      return [name, args, command, path.basename(this.readCwd(pid) || '')].includes(title);
    });
  }
  // Which agents the visible tab may hold, judging by the window title.
  agentsShownBy(title = '', entries, others, guess) {
    const claude = entries.filter((entry) => entry.agent === 'Claude');
    if (CLAUDE_GLYPH.test(title) && claude.length) return claude;
    const name = title.replace(STATUS_GLYPH, '').trim();
    if (!name) return entries;
    // Codex shows its project folder, after the task if there is one: "Fix the parser | demo".
    const codex = entries.filter(
      (entry) =>
        entry.agent === 'Codex' &&
        [name, name.split(' | ').at(-1)].includes(path.basename(this.readCwd(entry.pid) || '')),
    );
    if (codex.length) return codex;
    if (STATUS_GLYPH.test(title)) return entries;
    // Agents also show plain titles, such as a renamed Claude session.
    return guess && !this.shownShell(name, others) ? entries : [];
  }
  rankAgents(entries) {
    const bestByAgent = new Map();
    for (const entry of entries) {
      const activity = this.statTty(entry.tty) || 0;
      const previous = bestByAgent.get(entry.agent);
      if (
        !previous ||
        activity > previous.activity ||
        (activity === previous.activity && entry.pid > previous.pid)
      ) {
        bestByAgent.set(entry.agent, { activity, pid: entry.pid });
      }
    }
    return [...bestByAgent.entries()]
      .sort((a, b) => b[1].activity - a[1].activity || b[1].pid - a[1].pid)
      .map(([agent]) => agent);
  }
  async resolveTerminalWindow(window, processes, requestedAgent = 'Agent', guess = true) {
    if (!terminalClass.test((window?.class || '').toLowerCase())) return null;
    if (window.tty) return null; // Its agent is known, or it has none.
    const isGeneric = ['agent', 'this chat'].includes(requestedAgent.toLowerCase());
    const kittyAgent = await this.kittyTabAgent(window, processes);
    if (kittyAgent === NO_AGENT) return null;
    if (kittyAgent) {
      if (!isGeneric && kittyAgent.toLowerCase() !== requestedAgent.toLowerCase()) return null;
      const target = this.target(window, kittyAgent);
      return target ? { ...target, candidates: [kittyAgent] } : null;
    }
    const { entries, terminals, others } = terminalAgents(window.pid, processes);
    // Keys go to the visible tab, which may be a plain shell.
    const named = agentFor(window);
    const mentioned = entries.some(({ agent }) => agent === named);
    const shown =
      terminals.size > 1 && !mentioned
        ? this.agentsShownBy(window.title, entries, others, guess)
        : entries;
    let ranked = this.rankAgents(shown);
    if (mentioned) ranked = [named, ...ranked.filter((agent) => agent !== named)];
    if (terminals.size > 1 && ranked.length > 1) {
      const visible = await this.visibleAgent(window, shown).catch(() => null);
      if (visible && !isGeneric && visible.toLowerCase() !== requestedAgent.toLowerCase())
        return null;
      if (visible) ranked = [visible, ...ranked.filter((agent) => agent !== visible)];
    }
    const matching = isGeneric
      ? ranked
      : ranked.filter((agent) => agent.toLowerCase() === requestedAgent.toLowerCase());
    if (!matching.length) return null;
    const target = this.target(window, matching[0]);
    return target ? { ...target, candidates: matching } : null;
  }
  // Titles such as "Fix the login page" do not say whose they are. So give every agent's tab a
  // title of its own for a moment, and see which one the window shows.
  async visibleAgent(window, entries) {
    if (/konsole$/i.test(window.class)) {
      // Its titles leave out the ones that agents set.
      const single = (await this.windows()).filter(({ pid }) => pid === window.pid).length === 1;
      for (const { pid, agent } of entries) {
        const tab = this.konsole(pid);
        if (!tab || (await tab.current()) !== tab.session) continue;
        if (single || (await tab.window()) === window.address) return agent;
      }
      return null;
    }
    if (!this.writeTty) return null;
    const title = async () =>
      (await this.windows()).find(({ address }) => address === window.address)?.title || '';
    const marks = new Map();
    let shown = null;
    try {
      for (const { tty, agent } of entries) {
        if (marks.has(tty)) continue;
        this.writeTty(tty, '\x1b[22;2t'); // Remember the chat's title.
        marks.set(tty, { agent, mark: tabMark() });
      }
      for (let attempt = 0; attempt < 8 && !shown; attempt++) {
        for (const [tty, { mark }] of marks) this.writeTty(tty, `\x1b]2;${mark}\x07`);
        await new Promise((resolve) => setTimeout(resolve, 25));
        const now = await title();
        shown = [...marks].find(([, { mark }]) => now.includes(mark)) || null;
      }
    } finally {
      for (const [tty, { agent }] of marks)
        try {
          this.writeTty(tty, '\x1b[23;2t');
          // Only the visible tab's title is known. The others at least say whose they are.
          if (forgetsTitles(window))
            this.writeTty(tty, `\x1b]2;${tty === shown?.[0] ? ownTitle(window) : agent}\x07`);
        } catch {
          // That tab was just closed.
        }
    }
    if (!shown) return null;
    const [tty, { agent, mark }] = shown;
    for (let attempt = 0; attempt < 10; attempt++) {
      if (!(await title()).includes(mark)) return agent;
      // This terminal does not remember titles.
      if (attempt === 5) this.writeTty(tty, `\x1b]2;${ownTitle(window)}\x07`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return agent;
  }
  async automatic(requestedAgent = 'Agent') {
    const isGeneric = ['agent', 'this chat'].includes(requestedAgent.toLowerCase());
    const matches = (target) =>
      target?.agent && (isGeneric || target.agent.toLowerCase() === requestedAgent.toLowerCase());
    const focused = await this.focused();
    if (matches(focused)) return focused;
    let processes = null;
    const readProcesses = async () => {
      if (processes === null) processes = await this.processes();
      return processes;
    };
    // One process can own several windows, as in GNOME Terminal. Its agent may be in another one,
    // so look for a telling title everywhere before settling for a plain one.
    const alone = (window, windows) => windows.filter(({ pid }) => pid === window.pid).length === 1;
    // If the currently active window is a multi-tab terminal without a title match,
    // resolve among its tabs before falling back to a background window in list().
    if (this.readsProcesses) {
      const active = await this.active().catch(() => null);
      if (
        active &&
        terminalClass.test((active.class || '').toLowerCase()) &&
        !this.named(active, await readProcesses()).sure
      ) {
        const resolved = await this.resolveTerminalWindow(
          active,
          await readProcesses(),
          requestedAgent,
          !!agentFor(active) || alone(active, await this.windows()),
        );
        if (resolved) return resolved;
      }
    }
    const known = (await this.list()).find(matches);
    if (
      known &&
      !known.tty &&
      this.readsProcesses &&
      !this.named(known, await readProcesses()).sure
    ) {
      const window = { ...known, mapped: true };
      const resolved = await this.resolveTerminalWindow(window, processes, requestedAgent);
      if (resolved) return resolved;
    } else if (known) return known;
    // Original Hyprland behavior: most recently focused agent terminal, then
    // its foreground agent(s). Disambiguate kitty tabs via remote control when
    // available; otherwise rank by recent TTY activity and attach candidates.
    if (this.readsProcesses) {
      const windows = (await this.windows()).sort(
        (a, b) => (a.focusHistoryID ?? 99) - (b.focusHistoryID ?? 99),
      );
      const processText = await readProcesses();
      for (const guess of [false, true])
        for (const window of windows) {
          const resolved = await this.resolveTerminalWindow(
            window,
            processText,
            requestedAgent,
            guess || !!agentFor(window) || alone(window, windows),
          );
          if (resolved) return resolved;
        }
    }
    return null;
  }
  async focused() {
    const window = await this.active();
    if (!window) return null;
    if (!terminalClass.test((window.class || '').toLowerCase())) return this.target(window);
    if (!this.readsProcesses || window.tty) return this.target(window);
    const processes = await this.processes();
    const { agent, sure } = this.named(window, processes);
    if (sure) return this.target(window, agent);
    const kittyAgent = await this.kittyTabAgent(window, processes);
    if (kittyAgent === NO_AGENT) return null;
    if (kittyAgent) return this.target(window, kittyAgent);
    const windows = await this.windows();
    if (windows.filter((candidate) => candidate.pid === window.pid).length !== 1) return null;
    return this.target(window, terminalAgent(window.pid, processes));
  }
  async list() {
    if (!this.supported) return [];
    const windows = (await this.windows()).sort(
      (a, b) => (a.focusHistoryID ?? 99) - (b.focusHistoryID ?? 99),
    );
    const needsProcesses =
      this.readsProcesses &&
      windows.some(
        (window) => !window.tty && terminalClass.test((window.class || '').toLowerCase()),
      );
    const processes = needsProcesses ? await this.processes() : '';
    return windows
      .map((window) => {
        const terminal = terminalClass.test((window.class || '').toLowerCase());
        const unique =
          !window.tty && windows.filter((candidate) => candidate.pid === window.pid).length === 1;
        const agent =
          this.named(window, processes).agent ||
          (terminal && unique ? terminalAgent(window.pid, processes) : null);
        return this.target(window, agent, terminal);
      })
      .filter(Boolean);
  }
  // Wayland tells a program where the pointer is only while it is over one of its windows.
  async cursor() {
    if (!this.supported || this.adapter) return null;
    const { x, y } = JSON.parse(await this.command('hyprctl', ['-j', 'cursorpos']));
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  // Hyprland blurs whatever is behind a transparent window, which here is the whole screen.
  // The rule has to exist before the window does, or the blur flashes.
  async styleOverlay(title) {
    if (!this.supported || this.adapter) return;
    const fields =
      'float=true, no_blur=true, no_anim=true, no_shadow=true, border_size=0, rounding=0';
    const output = await this.command('hyprctl', [
      'eval',
      `hl.window_rule({name="openapple-feeder", match={title="^${title}$"}, ${fields}})`,
    ]);
    this.ruled = output.trim() === 'ok';
  }
  async positionOverlay(pid, title, bounds) {
    if (!this.supported || this.adapter) return;
    let own;
    // A window that was just shown takes a moment to reach the compositor.
    for (let attempt = 0; attempt < 10 && !own; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 20));
      own = (await this.windows()).find((window) => window.pid === pid && window.title === title);
    }
    if (!own) return;
    const address = `address:${own.address}`;
    // Releases before Lua configuration; the property was renamed along the way.
    if (!this.ruled)
      for (const property of ['noblur', 'no_blur', 'noanim', 'no_anim'])
        await this.command('hyprctl', ['setprop', address, property, '1']).catch(() => {});
    await this.dispatch(
      ['setfloating', address],
      `hl.dsp.window.float(${lua({ action: 'enable', window: address })})`,
    );
    await this.dispatch(
      ['resizewindowpixel', `exact ${bounds.width} ${bounds.height},${address}`],
      `hl.dsp.window.resize(${lua({ x: bounds.width, y: bounds.height, window: address })})`,
    );
    await this.dispatch(
      ['movewindowpixel', `exact ${bounds.x} ${bounds.y},${address}`],
      `hl.dsp.window.move(${lua({ x: bounds.x, y: bounds.y, window: address })})`,
    );
    // Until the mouse moves, Hyprland leaves the keyboard with the terminal, where Escape
    // interrupts the agent instead of dropping the apple.
    const pointer = await this.cursor().catch(() => null);
    await this.dispatch(['focuswindow', address], `hl.dsp.focus(${lua({ window: address })})`);
    // Focusing a window also throws the pointer to its center.
    if (pointer)
      await this.dispatch(
        ['movecursor', String(pointer.x), String(pointer.y)],
        `hl.dsp.cursor.move(${lua(pointer)})`,
      );
  }
  // Hyprland 0.56+ replaced `hyprctl dispatch NAME ARGS` with Lua dispatcher expressions.
  // Try the classic form first and remember when the compositor wants Lua.
  async dispatch(legacy, expression) {
    if (!this.luaDispatch) {
      let output;
      try {
        output = await this.command('hyprctl', ['dispatch', ...legacy]);
      } catch (error) {
        if (!luaRequired(error.stdout)) throw error;
        output = error.stdout;
      }
      if (!luaRequired(output)) return output;
      this.luaDispatch = true;
    }
    const output = await this.command('hyprctl', ['dispatch', expression]);
    if (/^(error|warning):/m.test(output || '')) throw new Error(`hyprctl: ${output.trim()}`);
    return output;
  }
  async focus(window) {
    if (this.adapter) await this.adapter.focus(window);
    else
      await this.dispatch(
        ['focuswindow', `address:${window.address}`],
        `hl.dsp.focus(${lua({ window: `address:${window.address}` })})`,
      );
  }
  async isFocused(window) {
    for (let attempt = 0; attempt < 10; attempt++) {
      if ((await this.active())?.address === window.address) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  }
  async press(keys) {
    if (this.adapter) return this.adapter.press(keys);
    const held = keys.slice(0, -1);
    return this.command('wtype', [
      ...held.flatMap((key) => ['-M', key]),
      '-k',
      keys.at(-1),
      ...held.flatMap((key) => ['-m', key]),
    ]);
  }
  // Bring the window and tab that a process runs in to the front.
  async openChat(pid) {
    if (!this.supported) return false;
    if (this.adapter?.open) return this.adapter.open(pid);
    const processes = await this.processes();
    const line = ancestors(pid, processes);
    const windows = (await this.windows())
      .filter((window) => window.mapped && !window.hidden)
      .sort((a, b) => (a.focusHistoryID ?? 99) - (b.focusHistoryID ?? 99));
    // A terminal's own window comes before the tab that the terminal was started from.
    const windowsOf = (entry) => {
      const own = windows.filter((window) => !window.tty && window.pid === entry.pid);
      return own.length ? own : windows.filter(({ tty }) => tty && tty === entry.tty);
    };
    const owner = line.find((entry) => windowsOf(entry).length);
    if (!owner) return false;
    const own = windowsOf(owner);
    const { entries, terminals } = terminalAgents(owner.pid, processes);
    terminals.delete(owner.tty); // Where the terminal itself was started.
    const inside = line.slice(0, line.indexOf(owner));
    const tty = inside.find((entry) => !entry.tty.startsWith('?'))?.tty;
    let window = own[0];
    if (/konsole$/i.test(window.class)) window = await this.openKonsoleTab(own, inside);
    else if (!window.tty && tty && terminalClass.test(window.class.toLowerCase())) {
      if (own.length + terminals.size > 2) {
        await this.openKittyPane(window, processes, inside);
        const agent = entries.find((entry) => entry.tty === tty)?.agent;
        window = await this.findTab(own, tty, terminals.size, agent);
        // With several windows, a wrong one is worse than none.
        if (!window && own.length === 1) [window] = own;
      }
    }
    if (!window) return false;
    await this.focus(window);
    return this.isFocused(window);
  }
  // Konsole tells the programs in a tab how to reach that tab. It keeps its own tab names, so
  // looking for a title would not work there.
  // Konsole tells every program which window and tab it runs in, and takes requests about them.
  konsole(pid) {
    const variables = this.readEnvironment(pid);
    const service = variables.match(/(?:^|\0)KONSOLE_DBUS_SERVICE=([\w.:-]+)/)?.[1];
    const place = variables.match(/(?:^|\0)KONSOLE_DBUS_WINDOW=\/Windows\/(\d+)/)?.[1];
    const session = variables.match(/(?:^|\0)KONSOLE_DBUS_SESSION=\/Sessions\/(\d+)/)?.[1];
    if (!service || !place || !session) return null;
    const call = (object, method, ...args) =>
      this.command('dbus-send', [
        '--session',
        '--print-reply',
        `--dest=${service}`,
        object,
        method,
        ...args,
      ]).catch((error) => {
        console.error(error.message);
        return '';
      });
    const number = async (...request) => (await call(...request)).match(/(\d+)\s*$/)?.[1];
    return {
      session,
      open: () =>
        call(`/Windows/${place}`, 'org.kde.konsole.Window.setCurrentSession', `int32:${session}`),
      current: () => number(`/Windows/${place}`, 'org.kde.konsole.Window.currentSession'),
      window: () => number(`/konsole/MainWindow_${place}`, 'org.kde.KMainWindow.winId'),
    };
  }
  async openKonsoleTab(own, inside) {
    for (const { pid } of inside) {
      const tab = this.konsole(pid);
      if (!tab) continue;
      await tab.open();
      if (own.length === 1) break;
      const id = await tab.window();
      return own.find((window) => window.address === id);
    }
    return own.length === 1 ? own[0] : null;
  }
  async openKittyPane(window, processes, inside) {
    const output = await this.kittyRemote(window, processes, 'ls');
    if (!output) return;
    const pids = new Set(inside.map((entry) => entry.pid));
    const pane = JSON.parse(output)
      .flatMap((osWindow) => osWindow.tabs.flatMap((tab) => tab.windows))
      .find((candidate) => pids.has(candidate.pid));
    if (pane) await this.kittyRemote(window, processes, 'focus-window', '--match', `id:${pane.id}`);
  }
  // How to go to the next tab of a window, or null when that cannot be done safely.
  async tabSwitcher(window, own) {
    const app = window.class.toLowerCase();
    if (this.adapter?.tabs && /^gnome-terminal/.test(app)) return this.adapter.tabs(window);
    const keys = NEXT_TAB.find(([name]) => name.test(app))?.[1];
    if (!keys || (this.adapter && !this.adapter.press)) return null;
    if (own.length > 1 && app !== 'kitty') return null;
    await this.focus(window);
    return async () => (await this.isFocused(window)) && (await this.press(keys), true);
  }
  // Terminals do not say which tab a process is in. So give the chat's own tab a title for a
  // moment, and look for the window that shows it, going through the tabs if none does.
  async findTab(own, tty, tabs, agent = 'Agent') {
    if (!this.writeTty) return null;
    const mark = tabMark();
    const titles = async () =>
      // Some terminals add words of their own around it.
      new Map((await this.windows()).map((window) => [window.address, window.title]));
    const look = async (before) => {
      // The agent may set its own title at any time, so repeat the mark.
      this.writeTty(tty, `\x1b]2;${mark}\x07`);
      for (let attempt = 0; attempt < 8; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const now = await titles();
        const found = own.find((window) => now.get(window.address)?.includes(mark));
        if (found) return found;
        if (before && now.get(before.address) !== before.title) return null;
      }
      return null;
    };
    this.writeTty(tty, '\x1b[22;2t'); // Remember the chat's title.
    let visible;
    try {
      visible = await look();
      if (visible) return visible;
      for (const window of own) {
        const next = await this.tabSwitcher(window, own);
        if (!next) continue;
        for (let tab = 1; tab < tabs; tab++) {
          const title = (await titles()).get(window.address);
          if (!(await next())) return null;
          if (await look({ address: window.address, title })) return window;
        }
      }
      return null;
    } finally {
      this.writeTty(tty, '\x1b[23;2t');
      if (forgetsTitles(own[0]))
        this.writeTty(tty, `\x1b]2;${(visible && ownTitle(visible)) || agent}\x07`);
    }
  }
  same(window, target) {
    return (
      window &&
      window.address === target.address &&
      window.pid === target.pid &&
      window.class === target.class &&
      // A tty names the tab for certain, so there the title may change as the agent works.
      (window.tty
        ? agentFor(window) === target.agent
        : stableTitle(window.title) === stableTitle(target.title))
    );
  }
  async prepare(target) {
    if (!this.supported)
      throw new Error(
        'Direct terminal delivery is unavailable in this desktop session. Use MCP to reply in the originating chat.',
      );
    const waiting = ({ title }) => /^[^\p{L}\p{N}]*Action Required\b/u.test(title || '');
    const chat = waiting(target)
      ? target
      : (await this.windows()).find((window) => this.same(window, target));
    // Enter would answer Gemini CLI's permission question instead of sending the message.
    if (chat && waiting(chat))
      throw new Error('That agent is waiting for your answer. Reply to it before feeding.');
    if (!chat) throw new Error('That chat changed or closed. Select it again before feeding.');
    await this.focus(target);
    for (let attempt = 0; attempt < 10; attempt++) {
      if (this.same(await this.active(), target)) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('Could not focus the selected chat. No message was sent.');
  }
  async send(target, variety, feedback = '') {
    if (!this.same(await this.active(), target))
      throw new Error('Focus changed. No message was sent.');
    const cultivar = variety.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ');
    const note = feedback.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').trim();
    // The MCP server's instructions tell agents how to respond, so this stays a plain gift.
    const article = /^[aeiou]/i.test(cultivar) ? 'an' : 'a';
    const message = `# 🍎 You get ${article} ${cultivar}!${note ? ` ${note}` : ''}`;
    if (this.adapter) await this.adapter.type(message, target);
    else await this.command('wtype', ['--', message], Math.max(2000, message.length * 8 + 1000));
    // Codex takes fast typing for a paste, where an immediate Enter only adds a line.
    await new Promise((resolve) => setTimeout(resolve, this.submitDelay));
    if (!this.same(await this.active(), target))
      throw new Error('Focus changed before submission. The feedback was not submitted.');
    if (this.adapter) await this.adapter.enter(target);
    else await this.command('wtype', ['-k', 'Return']);
    return { status: 'sent', recipient: target.label, message };
  }
}
module.exports = { ChatDelivery, agentFor, terminalAgent, terminalAgents };
