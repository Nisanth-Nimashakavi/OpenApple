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
  // A shell in ~/claude-app or an editor on CLAUDE.md only mentions the name.
  const match = title.match(
    /(?<![\w.~/\\-])(?:@[\w-]+\/)?(Codex|Claude|Gemini|AGY|Antigravity)(?:-(?:code|cli))?(?![\w/\\-]|\.\w)/i,
  );
  // Windows reports the agent process it found when the title does not name one.
  if (!match) return AGENT_NAMES[window.agent] || null;
  // "✳ Fix the Codex adapter" is Claude working on something about Codex.
  if (CLAUDE_GLYPH.test(title)) return 'Claude';
  if (GEMINI_GLYPH.test(title)) return 'Gemini';
  return /^(agy|antigravity)$/i.test(match[1])
    ? 'AGY'
    : match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
}

class ChatDelivery {
  constructor({
    run = runFile,
    platform = process.platform,
    environment = process.env,
    statTty,
    readCwd,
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
  async active() {
    if (!this.supported) return null;
    return this.adapter
      ? this.adapter.active()
      : JSON.parse(await this.command('hyprctl', ['-j', 'activewindow']));
  }
  async windows() {
    return this.adapter
      ? this.adapter.list()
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
  async kittyTabAgent(window, processText = '') {
    if (!/^kitty$/.test((window.class || '').toLowerCase())) return null;
    const socket = this.kittySocketFor(window.pid, processText);
    if (!socket) return null;
    let output;
    try {
      output = await this.command('kitten', ['@', '--to', socket, 'ls'], 1000);
    } catch (error) {
      if (error?.code !== 'ENOENT') return null;
      try {
        output = await this.command('kitty', ['@', '--to', socket, 'ls'], 1000);
      } catch {
        return null;
      }
    }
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
    if (STATUS_GLYPH.test(title)) return entries;
    const name = title.trim();
    if (!name) return entries;
    // An idle Codex shows only the name of its project folder.
    const codex = entries.filter(
      (entry) => entry.agent === 'Codex' && path.basename(this.readCwd(entry.pid) || '') === name,
    );
    if (codex.length) return codex;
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
    const shown =
      terminals.size > 1 ? this.agentsShownBy(window.title, entries, others, guess) : entries;
    const ranked = this.rankAgents(shown);
    const matching = isGeneric
      ? ranked
      : ranked.filter((agent) => agent.toLowerCase() === requestedAgent.toLowerCase());
    if (!matching.length) return null;
    const target = this.target(window, matching[0]);
    return target ? { ...target, candidates: matching } : null;
  }
  async automatic(requestedAgent = 'Agent') {
    const isGeneric = ['agent', 'this chat'].includes(requestedAgent.toLowerCase());
    const matches = (target) =>
      target?.agent && (isGeneric || target.agent.toLowerCase() === requestedAgent.toLowerCase());
    const focused = await this.focused();
    if (matches(focused)) return focused;
    let processes = null;
    const readProcesses = async () => {
      if (processes === null)
        processes = await this.command('ps', ['-eo', 'pid=,ppid=,comm=,tty=,stat=,args=']);
      return processes;
    };
    // One process can own several windows, as in GNOME Terminal. Its agent may be in another one,
    // so look for a telling title everywhere before settling for a plain one.
    const alone = async (window) =>
      (await this.windows()).filter(({ pid }) => pid === window.pid).length === 1;
    // If the currently active window is a multi-tab terminal without a title match,
    // resolve among its tabs before falling back to a background window in list().
    if (this.readsProcesses) {
      const active = await this.active().catch(() => null);
      if (active && terminalClass.test((active.class || '').toLowerCase()) && !agentFor(active)) {
        const resolved = await this.resolveTerminalWindow(
          active,
          await readProcesses(),
          requestedAgent,
          await alone(active),
        );
        if (resolved) return resolved;
      }
    }
    const known = (await this.list()).find(matches);
    if (known) return known;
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
            guess || (await alone(window)),
          );
          if (resolved) return resolved;
        }
    }
    return null;
  }
  async focused() {
    const window = await this.active();
    if (!window) return null;
    const known = this.target(window);
    if (known || !terminalClass.test((window.class || '').toLowerCase())) return known;
    if (!this.readsProcesses) return null;
    const processes = await this.command('ps', ['-eo', 'pid=,ppid=,comm=,tty=,stat=,args=']);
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
        (window) => terminalClass.test((window.class || '').toLowerCase()) && !agentFor(window),
      );
    const processes = needsProcesses
      ? await this.command('ps', ['-eo', 'pid=,ppid=,comm=,tty=,stat=,args='])
      : '';
    return windows
      .map((window) => {
        const terminal = terminalClass.test((window.class || '').toLowerCase());
        const unique = windows.filter((candidate) => candidate.pid === window.pid).length === 1;
        const agent =
          agentFor(window) || (terminal && unique ? terminalAgent(window.pid, processes) : null);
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
  same(window, target) {
    return (
      window &&
      window.address === target.address &&
      window.pid === target.pid &&
      window.class === target.class &&
      stableTitle(window.title) === stableTitle(target.title)
    );
  }
  async prepare(target) {
    if (!this.supported)
      throw new Error(
        'Direct terminal delivery is unavailable in this desktop session. Use MCP to reply in the originating chat.',
      );
    // Enter would answer Gemini CLI's permission question instead of sending the message.
    if (/^[^\p{L}\p{N}]*Action Required\b/u.test(target.title || ''))
      throw new Error('That agent is waiting for your answer. Reply to it before feeding.');
    const candidates = await this.windows();
    if (!candidates.some((window) => this.same(window, target)))
      throw new Error('That chat changed or closed. Select it again before feeding.');
    if (this.adapter) await this.adapter.focus(target);
    else
      await this.dispatch(
        ['focuswindow', `address:${target.address}`],
        `hl.dsp.focus(${lua({ window: `address:${target.address}` })})`,
      );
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
