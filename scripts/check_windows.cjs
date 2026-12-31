'use strict';
/* Native Windows acceptance: real Electron, real terminals, real mouse and keyboard input.
   Run from an unlocked interactive session: `npm run test:windows`. It types into terminals that
   it opens itself, uses a temporary orchard, and moves the mouse while it runs. */
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const { ChatDelivery } = require('../desktop/delivery.cjs');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openapple windows '));
const artifacts = process.env.OPENAPPLE_ARTIFACTS || path.join(directory, 'artifacts');
const only = process.env.OPENAPPLE_ONLY && new RegExp(process.env.OPENAPPLE_ONLY, 'i');
fs.mkdirSync(artifacts, { recursive: true });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(label, check, limit = 25000) {
  const deadline = Date.now() + limit;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await pause(150);
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ''}`);
}

// ── Real input and screenshots, independent of the adapter under test ───────
const probe = path.join(directory, 'probe.ps1');
fs.writeFileSync(
  probe,
  `param([string]$Action, [string]$A = '', [string]$B = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Probe {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
}
'@
[void][Probe]::SetProcessDPIAware()
switch ($Action) {
  'move' { [void][Probe]::SetCursorPos([int]$A, [int]$B) }
  'click' { [Probe]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [Probe]::mouse_event(4,0,0,0,[UIntPtr]::Zero) }
  'minimize' { [void][Probe]::ShowWindow([IntPtr][long]$A, 6) }
  'maximize' { [void][Probe]::ShowWindow([IntPtr][long]$A, 3) }
  'zoomed' { [Probe]::IsZoomed([IntPtr][long]$A) }
  'button' {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $isButton = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $B
    $box = [Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$A).FindFirst([Windows.Automation.TreeScope]::Descendants, $isButton).Current.BoundingRectangle
    '{0} {1}' -f [int]($box.X + $box.Width / 2), [int]($box.Y + $box.Height / 2)
  }
  'key' { [System.Windows.Forms.SendKeys]::SendWait($A) }
  'shot' {
    $r = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $r.Width, $r.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size)
    $bmp.Save($A, [System.Drawing.Imaging.ImageFormat]::Png)
  }
}
`,
);
const input = (...args) =>
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, ...args.map(String)],
    { timeout: 20000, encoding: 'utf8', windowsHide: true },
  );
const shot = (name) => input('shot', path.join(artifacts, `${name}.png`));

// ── A stand-in agent: owns the terminal title and records what is typed ─────
const agentScript = path.join(directory, 'agent.cjs');
fs.writeFileSync(
  agentScript,
  `const fs=require('fs');const [,,title,log]=process.argv;
process.stdout.write('\\x1b]0;'+title+'\\x07');
console.log('Stand-in agent: '+title);
process.stdin.setRawMode(true);process.stdin.setEncoding('utf8');
fs.writeFileSync(log+'.pid',String(process.pid));fs.writeFileSync(log,'');
process.stdin.on('data',d=>{fs.appendFileSync(log,d);process.stdout.write(d.replace(/\\r/g,'\\r\\n'));if(d==='\\x03')process.exit()});
setInterval(()=>{if(fs.existsSync(log+'.stop'))process.exit(0)},100);
setInterval(()=>process.stdout.write('\\x1b]0;'+title+'\\x07'),1000);`,
);
const which = (name) => {
  try {
    return execFileSync('where.exe', [name], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
  } catch {
    return null;
  }
};
const HOSTS = {
  conhost: () => ['conhost.exe', ['cmd.exe', '/d', '/c']],
  terminal: () =>
    which('wt.exe')
      ? ['wt.exe', ['-w', `openapple-${process.pid}-${counter}`, '--', 'cmd.exe', '/d', '/c']]
      : null,
  // A tab in the terminal window opened just before. By name, because "the last used window" may be
  // the one these checks run in.
  tab: () => [
    'wt.exe',
    ['-w', `openapple-${process.pid}-${counter - 1}`, 'nt', '--', 'cmd.exe', '/d', '/c'],
  ],
};
const opened = [];
let counter = 0;
// The process is recognisable as Claude Code even when its title is only a task summary.
const installed = (...name) => {
  const script = path.join(directory, 'node_modules', ...name, 'agent.cjs');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(agentScript, script);
  return script;
};
const packaged = installed('claude-code');
const codexPackage = installed('@openai', 'codex');
const geminiPackage = installed('@google', 'gemini-cli');
async function openAgent(host, agent = 'Claude', script = agentScript) {
  const [command, prefix] = HOSTS[host]();
  const title = `${agent} - acceptance ${++counter}`;
  const log = path.join(directory, `typed-${counter}.txt`);
  const pidBefore = new Set((await helper.list()).map((w) => w.address));
  // People start agents from a shell, so the terminal's process is the shell and not the agent.
  const launcher = path.join(directory, `start ${counter}.cmd`);
  fs.writeFileSync(
    launcher,
    `@chcp 65001 >nul\r\n@"${process.execPath}" "${script}" "${title}" "${log}"\r\n`,
  );
  const quoted = [...prefix, `"${launcher}"`].map((part) => `'${part}'`).join(',');
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `Start-Process ${command} -ArgumentList ${quoted}`],
    { timeout: 20000, windowsHide: true },
  );
  await until(`${host} agent started`, () => fs.existsSync(log));
  const window = await until(`${host} window titled`, async () =>
    (await helper.list()).find(
      (w) => (host === 'tab' || !pidBefore.has(w.address)) && (w.title || '').includes(title),
    ),
  );
  const pid = Number(fs.readFileSync(`${log}.pid`, 'utf8'));
  const entry = { title, log, pid, window, read: () => fs.readFileSync(log, 'utf8') };
  opened.push(entry);
  return entry;
}
// Exit normally, as a person would: Windows Terminal keeps the tab open after a killed process.
function closeAgent(entry) {
  fs.writeFileSync(`${entry.log}.stop`, '');
  opened.splice(opened.indexOf(entry), 1);
}

const helper = new ChatDelivery().adapter;
let app, base, token, socket;
let logs = '';
let sequence = 0;
const replies = new Map();
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function api(method, route, body, headers = {}) {
  const response = await fetch(base + route, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}
async function evaluate(expression) {
  const id = ++sequence;
  const reply = new Promise((resolve) => replies.set(id, resolve));
  socket.send(
    JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise: true },
    }),
  );
  const message = await Promise.race([
    reply,
    pause(8000).then(() => {
      throw new Error('Renderer did not answer');
    }),
  ]);
  assert.ok(!message.result.exceptionDetails, JSON.stringify(message));
  return message.result.result.value;
}
async function startApp() {
  const port = await freePort();
  const debug = await freePort();
  base = `http://127.0.0.1:${port}`;
  // Use the installed command, as people do, and not the Electron binary directly.
  const launcher = path.join(root, 'bin', 'openapple.js');
  const args = [launcher, '--tray-only', `--remote-debugging-port=${debug}`];
  app = spawn(process.execPath, args, {
    env: {
      ...process.env,
      OPENAPPLE_DATA_DIR: path.join(directory, 'orchard data'),
      OPENAPPLE_PORT: String(port),
      OPENAPPLE_SOUND: '0',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  app.stderr.on('data', (chunk) => (logs = (logs + chunk).slice(-6000)));
  await until('desktop ready', async () => {
    token = fs.readFileSync(path.join(directory, 'orchard data', 'bridge.token'), 'utf8').trim();
    return (await api('GET', '/health')).application === 'openapple';
  });
  const page = await until('overlay page', async () =>
    (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((t) =>
      t.url.endsWith('/overlay.html'),
    ),
  );
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    replies.get(message.id)?.(message);
    replies.delete(message.id);
  });
}
const petition = (extra = {}) =>
  api('POST', '/petitions', {
    request_id: crypto.randomUUID(),
    task: 'Native acceptance',
    agent: 'Agent',
    variety: 'Honeycrisp',
    ...extra,
  });
const record = (request) => api('GET', `/petitions/${request.id}`);
const held = (request) =>
  until(
    'apple is on the cursor',
    async () =>
      (await evaluate('currentDetails.id')) === request.id &&
      (await evaluate('apple.state')) === 'held',
  );
// Ask Windows, not the page: a window that was never shown still reports itself as visible.
const idle = () =>
  until(
    'overlay hidden',
    async () =>
      (await evaluate('apple.state')) === 'idle' &&
      (await helper.list()).every((window) => window.class !== 'electron'),
    20000,
  );
const settle = async (request, states) =>
  until(`delivery ${states}`, async () => states.includes((await record(request)).delivery_status));
async function clickApple(x = 640, y = 420) {
  input('move', x, y);
  await until('apple follows the real cursor', async () => {
    const [ax, ay, ratio] = await evaluate('[apple.x, apple.y, devicePixelRatio]');
    return Math.abs(ax * ratio - x) < 6 && Math.abs(ay * ratio - y) < 6;
  });
  input('click');
}
const EXPECTED = (variety = 'Honeycrisp') => `# 🍎 You get a ${variety}!\r`;

const tests = [];
const test = (name, run) => tests.push([name, run]);

for (const host of ['conhost', 'terminal'])
  test(`${host}: a real click types one exact Unicode message and submits it`, async () => {
    if (!HOSTS[host]()) return 'skipped: Windows Terminal is not installed';
    const agent = await openAgent(host);
    const before = (await api('GET', '/snapshot')).total_apples;
    const request = await petition();
    await held(request);
    assert.match(await evaluate('currentDetails.recipient'), /acceptance/);
    shot(`${host}-held`);
    await clickApple();
    await settle(request, ['sent', 'failed']);
    shot(`${host}-fed`);
    assert.equal((await record(request)).delivery_status, 'sent', logs);
    await pause(700);
    assert.equal(agent.read(), EXPECTED());
    assert.equal((await api('GET', '/snapshot')).total_apples, before + 1);
    closeAgent(agent);
  });

test('a minimized agent window is restored and fed', async () => {
  const agent = await openAgent('conhost');
  input('minimize', agent.window.address);
  const request = await petition();
  await held(request);
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(agent.read(), EXPECTED());
  closeAgent(agent);
});

test('a maximized agent whose title is only a task summary is found and stays maximized', async () => {
  const agent = await openAgent('conhost', '✳ Fix the parser', packaged);
  input('maximize', agent.window.address);
  const request = await petition();
  await held(request);
  assert.match(await evaluate('currentDetails.recipient'), /Fix the parser/);
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(agent.read(), EXPECTED());
  assert.match(input('zoomed', agent.window.address), /True/);
  closeAgent(agent);
});

test('terminal: an agent in one window does not mark another window as an agent', async () => {
  if (!HOSTS.terminal()) return 'skipped: Windows Terminal is not installed';
  // Windows Terminal runs all of its windows in one process.
  const agent = await openAgent('terminal', '✳ Fix the parser', packaged);
  const shell = await openAgent('terminal', 'Notes');
  const seen = async (entry) =>
    (await helper.list()).find((window) => window.address === entry.window.address).agent;
  assert.equal(await seen(agent), 'claude');
  assert.equal(await seen(shell), null);
  const request = await petition();
  await held(request);
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(agent.read(), EXPECTED());
  assert.equal(shell.read(), '');
  closeAgent(agent);
  closeAgent(shell);
});

test('terminal: agents whose titles do not name them are told apart', async () => {
  if (!HOSTS.terminal()) return 'skipped: Windows Terminal is not installed';
  const codex = await openAgent('terminal', 'write docs | demo', codexPackage);
  const gemini = await openAgent('terminal', '◇  Ready (demo)', geminiPackage);
  const request = await petition({ agent: 'Codex', variety: 'Fuji' });
  await held(request);
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(codex.read(), EXPECTED('Fuji'));
  assert.equal(gemini.read(), '');
  const windows = await helper.list();
  const seen = (entry) => windows.find((w) => w.address === entry.window.address).agent;
  assert.deepEqual([seen(codex), seen(gemini)], ['codex', 'gemini']);
  closeAgent(codex);
  closeAgent(gemini);
});

test('another window taking focus stops the helper from typing', async () => {
  const agent = await openAgent('conhost', 'Claude');
  const bystander = await openAgent('conhost', 'Notes');
  await helper.focus(bystander.window);
  await assert.rejects(helper.type('misdirected', agent.window), /Focus changed/);
  await assert.rejects(helper.enter(agent.window), /Focus changed/);
  await pause(300);
  assert.equal(agent.read() + bystander.read(), '');
  closeAgent(agent);
  closeAgent(bystander);
});

test('the apple shown on the cursor is the one that is given', async () => {
  const agent = await openAgent('conhost');
  const request = await petition({ variety: 'Cosmic Crisp' });
  await held(request);
  await pause(400);
  input('key', '{DOWN}');
  await until('next apple', async () => (await evaluate('variety')) === 'Granny Smith');
  shot('chosen');
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(agent.read(), EXPECTED('Granny Smith'));
  closeAgent(agent);
});

test('with two agents open, only the requested one receives the message', async () => {
  const codex = await openAgent('conhost', 'Codex');
  const claude = await openAgent('conhost', 'Claude');
  const request = await petition({ agent: 'Codex', variety: 'Fuji' });
  await held(request);
  await clickApple();
  await settle(request, ['sent', 'failed']);
  assert.equal((await record(request)).delivery_status, 'sent', logs);
  await pause(500);
  assert.equal(codex.read(), EXPECTED('Fuji'));
  assert.equal(claude.read(), '');
  closeAgent(codex);
  closeAgent(claude);
});

test('closing the terminal before the click never types elsewhere', async () => {
  const bystander = await openAgent('conhost', 'Notes');
  const agent = await openAgent('conhost', 'Claude');
  const request = await petition();
  await held(request);
  closeAgent(agent);
  await until('agent window gone', async () =>
    (await helper.list()).every((w) => w.address !== agent.window.address),
  );
  await clickApple();
  await pause(4000);
  assert.equal(bystander.read(), '');
  assert.notEqual((await record(request)).delivery_status, 'sent');
  // The message about it can be closed, although the apple is waiting on top of everything.
  const message = await until('error message', async () =>
    (await helper.list()).find((w) => w.class === 'electron' && w.title === 'Error'),
  );
  shot('closed-chat');
  input('move', ...input('button', message.address, 'OK').trim().split(' '));
  input('click');
  await until('error message closed', async () =>
    (await helper.list()).every((w) => w.address !== message.address),
  );
  assert.equal((await record(request)).state, 'pending');
  await api('POST', `/petitions/${request.id}/cancel`, {});
  closeAgent(bystander);
});

// An agent's request, sent the way its MCP server sends it.
const ask = (agent) =>
  api(
    'POST',
    '/petitions',
    { request_id: crypto.randomUUID(), task: 'Done', agent: 'Claude', source: 'mcp' },
    { 'X-OpenApple-Origin': String(agent.pid) },
  );
async function opens(agent, bystander) {
  const request = await ask(agent);
  await held(request);
  const shown = (await helper.list()).find((w) => w.address === agent.window.address);
  assert.ok(shown.title.includes(agent.title), `showing ${shown.title}`);
  await pause(300);
  input('key', '{ESC}');
  await idle();
  await until(
    'the asking chat is in front',
    async () => (await helper.active())?.address === agent.window.address,
  );
  assert.equal(agent.read() + bystander.read(), '');
}

test('an agent asking for an apple brings its own window to the front', async () => {
  const agent = await openAgent('conhost', '✳ Fix the parser', packaged);
  const bystander = await openAgent('conhost', 'Notes');
  input('minimize', agent.window.address);
  await helper.focus(bystander.window);
  await opens(agent, bystander);
  closeAgent(agent);
  closeAgent(bystander);
});

test('terminal: an agent asking for an apple brings its own tab to the front', async () => {
  if (!HOSTS.terminal()) return 'skipped: Windows Terminal is not installed';
  const agent = await openAgent('terminal', '✳ Fix the parser', packaged);
  const tab = await openAgent('tab', 'Shell');
  assert.equal(tab.window.address, agent.window.address);
  const bystander = await openAgent('conhost', 'Notes');
  await helper.focus(bystander.window);
  await opens(agent, bystander);
  assert.equal(tab.read(), '');
  closeAgent(tab);
  closeAgent(agent);
  closeAgent(bystander);
});

test('Escape drops the apple without an award', async () => {
  const before = (await api('GET', '/snapshot')).total_apples;
  const request = await petition();
  await held(request);
  await pause(300);
  input('key', '{ESC}');
  await until('cancelled', async () => (await record(request)).state === 'cancelled');
  assert.equal((await api('GET', '/snapshot')).total_apples, before);
});

test('Escape drops an apple that arrived while the agent had focus, without interrupting it', async () => {
  const agent = await openAgent('conhost');
  await helper.focus(agent.window);
  const request = await petition({ source: 'mcp', agent: 'Claude' });
  await held(request);
  await pause(400);
  input('key', '{ESC}');
  await until('cancelled', async () => (await record(request)).state === 'cancelled');
  assert.equal(agent.read(), '');
  closeAgent(agent);
});

test('an MCP petition returns to its own chat and types nothing', async () => {
  const agent = await openAgent('conhost');
  const request = await petition({ source: 'mcp', agent: 'Claude' });
  await held(request);
  await clickApple();
  await until('approved', async () => (await record(request)).state === 'approved');
  await pause(1500);
  assert.equal(agent.read(), '');
  closeAgent(agent);
});

(async () => {
  if (process.platform !== 'win32') throw new Error('Run this check on Windows');
  const results = [];
  try {
    await startApp();
    for (const [name, run] of tests) {
      if (only && !only.test(name)) continue;
      const started = Date.now();
      try {
        await idle();
        const note = await run();
        results.push({ name, ok: true, note });
        console.log(`${note ? 'SKIP' : 'ok  '} ${name} ${note || `(${Date.now() - started} ms)`}`);
      } catch (error) {
        results.push({ name, ok: false, error: error.stack });
        console.log(`FAIL ${name}\n${error.stack}`);
        try {
          shot(`failure-${results.length}`);
        } catch {}
        for (const entry of [...opened]) closeAgent(entry);
        for (const row of await api('GET', '/snapshot')
          .then((s) => s.history)
          .catch(() => []))
          if (row.state === 'pending') await api('POST', `/petitions/${row.id}/cancel`, {});
      }
    }
  } finally {
    for (const entry of [...opened]) closeAgent(entry);
    await pause(500);
    socket?.close();
    if (app && app.exitCode === null) {
      const closed = new Promise((resolve) => app.once('close', resolve));
      // Killing only the launcher would leave Electron running.
      execFileSync('taskkill.exe', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
      await Promise.race([closed, pause(5000)]);
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} native Windows checks passed`);
  if (failed || !results.length) {
    console.log(`Electron log:\n${logs}`);
    process.exitCode = 1;
  } else if (!process.env.OPENAPPLE_ARTIFACTS)
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
})().catch((error) => {
  console.error(error, logs);
  process.exitCode = 1;
});
