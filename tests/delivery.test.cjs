'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { ChatDelivery, agentFor } = require('../desktop/delivery.cjs');
const { WindowsSession } = require('../desktop/platforms.cjs');
const chat = {
  address: '0x123',
  class: 'kitty',
  pid: 123,
  title: 'Codex — OpenApple',
  mapped: true,
};
function fixture() {
  const calls = [];
  let active = { ...chat };
  let afterTyping = null;
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    run: async (command, args) => {
      calls.push({ command, args });
      if (command === 'hyprctl' && args.includes('clients'))
        return { stdout: JSON.stringify([chat]) };
      if (command === 'hyprctl' && args.includes('activewindow'))
        return { stdout: JSON.stringify(active) };
      if (command === 'wtype' && args.includes('--') && afterTyping) active = afterTyping;
      return { stdout: '' };
    },
  });
  return {
    delivery,
    calls,
    setActive(value) {
      active = value;
    },
    afterTyping(value) {
      afterTyping = value;
    },
  };
}

test('recipient detection does not infer an agent from an unrelated window', () => {
  assert.equal(agentFor({ class: 'firefox', title: 'YouTube' }), null);
  assert.equal(agentFor({ class: 'kitty', title: 'zsh' }), null);
  assert.equal(agentFor({ class: 'unknown-app', title: 'Codex notes' }), null);
  assert.equal(agentFor(chat), 'Codex');
  assert.equal(agentFor({ class: 'claude', title: 'A conversation' }), null);
  assert.equal(agentFor({ class: 'firefox', title: 'Codex' }), null);
});

test('manual feed identifies one recipient and sends a request for a chat reaction', async () => {
  const { delivery, calls } = fixture();
  const target = await delivery.focused();
  assert.equal(target.agent, 'Codex');
  assert.match(target.label, /OpenApple/);
  await delivery.prepare(target);
  const receipt = await delivery.send(target, 'Fuji');
  assert.equal(receipt.status, 'sent');
  const typing = calls.find((call) => call.command === 'wtype' && call.args.includes('--'));
  assert.equal(typing.args.at(-1), '# 🍎 You get a Fuji!');
  assert.deepEqual(calls.at(-1), { command: 'wtype', args: ['-k', 'Return'] });
});

test('a changed tab/title aborts before any typing', async () => {
  const { delivery, calls, setActive } = fixture();
  const target = await delivery.focused();
  setActive({ ...chat, title: 'Other chat' });
  await assert.rejects(delivery.send(target, 'Honeycrisp'), /Focus changed/);
  assert.ok(!calls.some((call) => call.command === 'wtype'));
});

test('Gemini CLI is recognized behind Node flags', () => {
  const { terminalAgent } = require('../desktop/delivery.cjs');
  const processes = [
    '100 123 zsh pts/1 Ss zsh',
    '102 100 node pts/1 Sl+ /usr/bin/node --max-old-space-size=4093 /usr/lib/node_modules/@google/gemini-cli/bundle/gemini.js',
  ].join('\n');
  assert.equal(terminalAgent(123, processes), 'Gemini');
});

test('an animated status glyph in the title does not invalidate the chat', async () => {
  const { delivery, setActive } = fixture();
  const target = { ...(await delivery.focused()), title: '✳ Codex — OpenApple' };
  setActive({ ...chat, title: '⠐ Codex — OpenApple' });
  const receipt = await delivery.send(target, 'Fuji');
  assert.equal(receipt.status, 'sent');
});

test('Gemini status words do not invalidate the chat, and its questions are never answered', async () => {
  const { delivery, calls, setActive } = fixture();
  const ready = { ...chat, title: '◇  Ready (demo)', agent: 'Gemini' };
  setActive({ ...ready, title: '✦  Working… (demo)' });
  assert.equal((await delivery.send(ready, 'Fuji')).status, 'sent');
  calls.length = 0;
  setActive({ ...ready, title: '✋  Action Required (demo)' });
  await assert.rejects(delivery.send(ready, 'Fuji'), /Focus changed/);
  await assert.rejects(
    delivery.prepare({ ...ready, title: '✋  Action Required (demo)' }),
    /waiting for your answer/,
  );
  assert.ok(!calls.some((call) => call.command === 'wtype'));
});

test('Enter waits until typing no longer looks like a paste', async () => {
  const { delivery, calls } = fixture();
  const target = await delivery.focused();
  const started = Date.now();
  await delivery.send(target, 'Fuji');
  assert.ok(Date.now() - started >= 250);
  assert.deepEqual(calls.at(-1).args, ['-k', 'Return']);
});

test('focus switching while typing prevents submission into the new window', async () => {
  const { delivery, calls, afterTyping } = fixture();
  const target = await delivery.focused();
  afterTyping({ ...chat, address: '0xother' });
  await assert.rejects(delivery.send(target, 'Honeycrisp'), /not submitted/);
  assert.ok(!calls.some((call) => call.command === 'wtype' && call.args.includes('-k')));
});

test('unsupported desktops do not receive blind global input', async () => {
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { WAYLAND_DISPLAY: 'wayland-1' },
  });
  assert.deepEqual(await delivery.list(), []);
  assert.equal(await delivery.focused(), null);
  await assert.rejects(delivery.prepare(chat), /unavailable/);
});

test('overlay positioning affects only the feeder owned by this process', async () => {
  const { delivery, calls } = fixture();
  await delivery.positionOverlay(999, 'OpenApple feeder', {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  });
  assert.ok(!calls.some((call) => call.args[0] === 'dispatch'));
  await delivery.positionOverlay(chat.pid, chat.title, { x: 0, y: 0, width: 1920, height: 1080 });
  const dispatches = calls.filter((call) => call.args[0] === 'dispatch');
  assert.deepEqual(
    dispatches.map((call) => call.args[1]),
    ['setfloating', 'resizewindowpixel', 'movewindowpixel', 'focuswindow'],
  );
  assert.ok(dispatches.every((call) => call.args[2].includes('address:0x123')));
});

test('terminal inference requires one TTY and a foreground agent', () => {
  const { terminalAgent } = require('../desktop/delivery.cjs');
  const foreground = '100 123 zsh pts/1 Ss zsh\n101 100 codex pts/1 Sl+ codex';
  assert.equal(terminalAgent(123, foreground), 'Codex');
  assert.equal(terminalAgent(123, foreground.replace('Sl+', 'Sl')), null);
  assert.equal(terminalAgent(123, foreground + '\n102 123 zsh pts/2 Ss+ zsh'), null);
  assert.equal(terminalAgent(123, '100 123 zsh pts/1 Ss+ zsh\n101 100 codex ? Sl codex'), null);
});

test('typed rewards stay on one commented line if a terminal is mistakenly selected', async () => {
  const { delivery, calls } = fixture();
  const target = await delivery.focused();
  await delivery.send(target, 'Fuji\nwrong', 'Nice fix\r\nDo it again');
  const message = calls.find((call) => call.command === 'wtype').args.at(-1);
  assert.ok(message.startsWith('# '));
  assert.ok(!/[\r\n]/.test(message));
  assert.match(message, /Nice fix/);
});

// A stand-in for xdotool and xprop. `windows` lists the bottom window first, as X11 does.
function fakeX11(windows, { old = false, ps = '', stealsFocus = 0, unfocused = false } = {}) {
  const calls = [];
  let active = windows.at(-1).id;
  const run = async (command, args) => {
    calls.push({ command, args });
    const found = windows.find((window) => args.includes(window.id));
    const answers = {
      getactivewindow: () => {
        if (unfocused) throw new Error('XGetWindowProperty[_NET_ACTIVE_WINDOW] failed (code=1)');
        return active;
      },
      getwindowpid: () => found.pid,
      getwindowname: () => found.title,
      getwindowclassname: () => {
        if (old) throw new Error('xdotool: Unknown command: getwindowclassname');
        return found.class;
      },
      windowactivate: () => {
        if (stealsFocus-- <= 0) active = args.at(-1);
        return '';
      },
      '-root': () =>
        `_NET_CLIENT_LIST_STACKING(WINDOW): window id # ${windows
          .map((window) => `0x${Number(window.id).toString(16)}`)
          .join(', ')}\n_NET_CLIENT_LIST:  not found.`,
      '-id': () => `WM_CLASS(STRING) = "${found.class}-server", "${found.class}"\n`,
      '-eo': () => ps,
    };
    return { stdout: `${answers[args[0]]?.() ?? ''}\n` };
  };
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { DISPLAY: ':99' },
    submitDelay: 0,
    run,
  });
  return { delivery, calls };
}

for (const old of [false, true])
  test(`X11 finds the agent and sends literal Unicode with ${old ? 'an old' : 'a current'} xdotool`, async () => {
    const { delivery, calls } = fakeX11(
      [{ id: '123', pid: 42, class: 'Gnome-terminal', title: 'Codex' }],
      { old },
    );
    const target = await delivery.focused();
    await delivery.prepare(target);
    await delivery.send(target, 'Fuji', 'literal $() `text`');
    assert.equal(target.pid, 42);
    const typed = calls.filter((call) => call.args[0] === 'type').map((call) => call.args);
    assert.equal(
      typed.map((args) => args.at(-1)).join(''),
      '# 🍎 You get a Fuji! literal $() `text`',
    );
    // Terminals miss an emoji whose borrowed key is released at once.
    assert.deepEqual(typed.find((args) => args.at(-1) === '🍎').slice(2, 4), ['--delay', '60']);
    assert.deepEqual(calls.at(-1).args, ['key', '--clearmodifiers', 'Return']);
  });

test('X11 finds the agent when no window is focused', async () => {
  const { delivery } = fakeX11([{ id: '7', pid: 70, class: 'kitty', title: '✳ Claude Code' }], {
    unfocused: true,
  });
  assert.equal((await delivery.automatic()).address, '7');
});

test('one terminal process with several windows feeds the one that shows the agent', async () => {
  const windows = [
    { id: '7', pid: 70, class: 'Gnome-terminal', title: '✳ Fix login page' },
    { id: '8', pid: 70, class: 'Gnome-terminal', title: 'Notes' },
  ];
  const ps = '71 70 claude pts/1 Sl+ claude\n81 70 bash pts/2 Ss+ bash\n';
  const { delivery } = fakeX11(windows, { ps });
  assert.equal((await delivery.automatic()).address, '7');
  // A renamed session has no telling title, but it is still the only choice besides a shell.
  windows[0].title = 'Launch video';
  windows[1].title = '~/notes';
  assert.equal((await delivery.automatic()).address, '7');
});

test('X11 finds Claude behind a task title and keeps asking until focus sticks', async () => {
  const { delivery, calls } = fakeX11(
    [
      { id: '7', pid: 70, class: 'Xfce4-terminal', title: '✳ Fix login page' },
      { id: '8', pid: 80, class: 'XTerm', title: 'plain shell' },
    ],
    {
      stealsFocus: 2,
      ps: '71 70 claude pts/1 Sl+ claude\n81 80 bash pts/2 Ss+ bash\n',
    },
  );
  const target = await delivery.automatic();
  assert.equal(target.agent, 'Claude');
  assert.equal(target.address, '7');
  await delivery.prepare(target);
  assert.equal(calls.filter((call) => call.args[0] === 'windowactivate').length, 3);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform} helper protocol keeps message data separate from executable code`, async () => {
    const calls = [];
    const targetWindow = { ...chat, class: platform === 'darwin' ? 'terminal' : 'windowsterminal' };
    const delivery = new ChatDelivery({
      platform,
      environment: {},
      run: async (command, args) => {
        calls.push({ command, args });
        const action = args.at(-2);
        return {
          stdout:
            action === 'list'
              ? JSON.stringify([targetWindow])
              : action === 'active'
                ? JSON.stringify(targetWindow)
                : '',
        };
      },
    });
    const target = await delivery.focused();
    await delivery.prepare(target);
    await delivery.send(target, 'Honeycrisp', 'hello " 🍎');
    const data = calls.find((c) => c.args.at(-2) === 'type').args.at(-1);
    const request = JSON.parse(
      platform === 'win32' ? Buffer.from(data, 'base64').toString('utf8') : data,
    );
    const message = request.text;
    // The helper needs the target to refuse typing after a focus change.
    assert.equal(request.address, targetWindow.address);
    assert.equal(request.pid, targetWindow.pid);
    assert.match(message, /hello " 🍎/);
    assert.equal(calls.at(-1).args.at(-2), 'enter');
  });
}

test('Windows agent processes identify a terminal whose title is a task summary', () => {
  const window = { class: 'windowsterminal', title: '✳ Fix the parser' };
  assert.equal(agentFor(window), null);
  assert.equal(agentFor({ ...window, agent: 'claude' }), 'Claude');
  assert.equal(agentFor({ ...window, agent: 'unknown' }), null);
  assert.equal(agentFor({ ...window, class: 'firefox', agent: 'claude' }), null);
});

test('a Kitty tab without an agent is not fed because another tab has one', async () => {
  const window = { ...chat, class: 'kitty', title: 'zsh', pid: 50 };
  const kitty = [
    {
      is_focused: true,
      tabs: [
        {
          is_focused: true,
          windows: [{ is_focused: true, foreground_processes: [{ cmdline: ['zsh'] }] }],
        },
        { windows: [{ foreground_processes: [{ cmdline: ['claude'] }] }] },
      ],
    },
  ];
  const processes =
    '50 1 kitty ? Sl kitty --listen-on unix:/tmp/k\n51 50 zsh pts/1 Ss+ zsh\n52 50 zsh pts/2 Ss zsh\n53 52 claude pts/2 Sl+ claude';
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    run: async (command, args) => ({
      stdout:
        command === 'ps'
          ? processes
          : command === 'kitten'
            ? JSON.stringify(kitty)
            : JSON.stringify(args.includes('clients') ? [window] : window),
    }),
  });
  assert.equal(await delivery.automatic(), null);
});

// A stand-in for windows.ps1 speaking the same line protocol.
const fakeHelper = `require('readline').createInterface({input:process.stdin}).on('line',(line)=>{
  const [id,action,data]=line.split(' ');
  if(action==='enter')process.exit(3);
  if(action==='focus')return;
  const value=Buffer.from(data,'base64').toString('utf8');
  console.log(JSON.stringify(action==='type'?{id:+id,error:'Focus changed; stopped typing'}:{id:+id,value}));
})`;

test('the Windows helper stays open, reports errors, and recovers from a crash', async () => {
  let starts = 0;
  const session = new WindowsSession((command, args, options) => {
    starts++;
    assert.equal(command, 'powershell.exe');
    assert.equal(args.at(-1), 'serve');
    return spawn(process.execPath, ['-e', fakeHelper], options);
  });
  assert.deepEqual(
    await Promise.all([session.request('active', 'é 🍎'), session.request('list', 'b')]),
    ['é 🍎', 'b'],
  );
  await assert.rejects(session.request('type', 'x'), /Focus changed/);
  assert.equal(starts, 1);
  await assert.rejects(session.request('enter', ''), /helper stopped/);
  assert.equal(await session.request('active', 'again'), 'again');
  assert.equal(starts, 2);
  // A helper that stops answering is ended, so its input cannot arrive late.
  const { child } = session;
  await assert.rejects(session.request('focus', '', 200), /timed out/);
  assert.equal(child.killed, true);
  assert.equal(await session.request('active', 'new'), 'new');
  session.child.kill();
});

test('missing delivery utility surfaces the error without typing', async () => {
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { DISPLAY: ':99' },
    run: async () => {
      throw Object.assign(new Error('xdotool not found'), { code: 'ENOENT' });
    },
  });
  await assert.rejects(delivery.focused(), /xdotool not found/);
});

test('stale and concurrent feed decisions cannot focus or award twice', async () => {
  const { FeedCoordinator } = require('../desktop/feeding.cjs');
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  let prepared = 0,
    awarded = 0;
  const current = { id: 'one', source: 'desktop' };
  const coordinator = new FeedCoordinator({
    reviews: {
      current,
      decide: async () => {
        awarded++;
        return { id: 'one', state: 'cancelled' };
      },
    },
    delivery: {
      prepare: async () => {
        prepared++;
        await wait;
      },
    },
    targets: new Map([['one', {}]]),
  });
  await assert.rejects(
    coordinator.decide({ id: 'stale', outcome: 'approved' }),
    /no longer active/,
  );
  assert.equal(prepared, 0);
  const first = coordinator.decide({ id: 'one', outcome: 'approved' });
  await assert.rejects(coordinator.decide({ id: 'one', outcome: 'approved' }), /already/);
  release();
  await first;
  assert.equal(awarded, 1);
});

test('automatic targeting uses a matching focused agent or a recognized recent terminal', async () => {
  const { delivery } = fixture();
  assert.equal((await delivery.automatic()).agent, 'Codex');
  assert.equal(await delivery.automatic('Claude'), null);
  delivery.focused = async () => null;
  assert.equal((await delivery.automatic()).agent, 'Codex');
  delivery.list = async () => [{ agent: null, title: 'shell' }];
  assert.equal(await delivery.automatic(), null);
});

test('delivery failures retain approval and record failure without replay', async () => {
  const { FeedCoordinator } = require('../desktop/feeding.cjs');
  let sent = 0;
  const statuses = [];
  const result = { id: 'one', state: 'approved', variety: 'Fuji' };
  const reviews = {
    current: { id: 'one', source: 'desktop' },
    decide: async () => {
      reviews.current = null;
      return result;
    },
  };
  const coordinator = new FeedCoordinator({
    reviews,
    targets: new Map([['one', {}]]),
    delivery: {
      prepare: async () => {},
      send: async () => {
        sent++;
        throw new Error('Input denied');
      },
    },
    backend: {
      call: async (_, args) => {
        statuses.push(args.status);
        return { ...result, delivery_status: args.status };
      },
    },
  });
  const receipt = await coordinator.decide({ id: 'one', outcome: 'approved' });
  assert.equal(receipt.state, 'approved');
  assert.equal(receipt.delivery_status, 'failed');
  assert.match(receipt.deliveryError, /Input denied/);
  await assert.rejects(coordinator.decide({ id: 'one', outcome: 'approved' }), /no longer active/);
  assert.equal(sent, 1);
  assert.deepEqual(statuses, ['sending', 'failed']);
});

test('no detected agent still permits the original apple gesture without typing', async () => {
  const { FeedCoordinator } = require('../desktop/feeding.cjs');
  let celebrated = 0;
  const feeder = new FeedCoordinator({
    reviews: {
      current: { id: 'one', source: 'desktop' },
      decide: async () => ({ id: 'one', state: 'approved' }),
    },
    targets: new Map(),
    delivery: {
      send: () => {
        throw new Error('Must not type');
      },
    },
    onCommitted: () => celebrated++,
  });
  assert.equal((await feeder.decide({ id: 'one', outcome: 'approved' })).state, 'approved');
  assert.equal(celebrated, 1);
});

test('Hyprland Lua dispatch is used when the classic syntax is rejected', async () => {
  const calls = [];
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    run: async (command, args) => {
      calls.push(args);
      if (args.includes('clients') || args.includes('activewindow'))
        return { stdout: JSON.stringify(args.includes('clients') ? [chat] : chat) };
      if (args[0] === 'dispatch' && !args[1].startsWith('hl.')) {
        const error = new Error('Command failed');
        error.stdout = 'error: ... dispatch in lua is a shorthand for hl.dispatch(...)';
        throw error;
      }
      return { stdout: 'ok' };
    },
  });
  await delivery.prepare(await delivery.focused());
  await delivery.positionOverlay(chat.pid, chat.title, { x: 5, y: 6, width: 70, height: 80 });
  const lua = calls.filter((args) => args[0] === 'dispatch' && args[1].startsWith('hl.'));
  assert.deepEqual(
    lua.map((args) => args[1]),
    [
      'hl.dsp.focus({window="address:0x123"})',
      'hl.dsp.window.float({action="enable", window="address:0x123"})',
      'hl.dsp.window.resize({x=70, y=80, window="address:0x123"})',
      'hl.dsp.window.move({x=5, y=6, window="address:0x123"})',
      'hl.dsp.focus({window="address:0x123"})',
    ],
  );
  // Only the first dispatch probes the classic syntax.
  assert.equal(calls.filter((args) => args[0] === 'dispatch').length, 6);
});

test('multi-tab terminal uses kitty remote control when available to select the active tab agent', async () => {
  const kittyWindow = {
    address: '0x75462',
    class: 'kitty',
    pid: 75462,
    title: 'Polish UI',
    mapped: true,
    focusHistoryID: 0,
  };
  const psOutput = [
    '75462 1 kitty tty1 Sl+ kitty --listen-on=unix:/tmp/kitty-75462',
    '100 75462 zsh pts/4 Ss zsh',
    '101 100 claude pts/4 Sl+ claude',
    '200 75462 zsh pts/0 Ss zsh',
    '201 200 codex pts/0 Sl+ /home/user/.nvm/bin/codex',
  ].join('\n');
  const kittyLs = [
    {
      id: 1,
      is_focused: true,
      tabs: [
        {
          id: 1,
          is_focused: false,
          is_active: false,
          windows: [{ is_focused: false, foreground_processes: [{ cmdline: ['claude'] }] }],
        },
        {
          id: 2,
          is_focused: true,
          is_active: true,
          windows: [
            {
              is_focused: true,
              foreground_processes: [{ cmdline: ['/home/user/.nvm/bin/codex'] }],
            },
          ],
        },
      ],
    },
  ];
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    run: async (command, args) => {
      if (command === 'hyprctl' && args.includes('activewindow'))
        return { stdout: JSON.stringify(kittyWindow) };
      if (command === 'hyprctl' && args.includes('clients'))
        return { stdout: JSON.stringify([kittyWindow]) };
      if (command === 'ps') return { stdout: psOutput };
      if (command === 'kitten' && args[0] === '@' && args[2] === 'unix:/tmp/kitty-75462')
        return { stdout: JSON.stringify(kittyLs) };
      throw new Error(`Unexpected command: ${command} ${args.join(' ')}`);
    },
  });
  const focused = await delivery.focused();
  assert.equal(focused.agent, 'Codex');
  const auto = await delivery.automatic();
  assert.equal(auto.agent, 'Codex');
});

test("multi-tab terminal without kitty socket feeds the visible tab unless its title is a shell's", async () => {
  const kittyWindow = {
    address: '0x75462',
    class: 'kitty',
    pid: 75462,
    title: 'Polish UI',
    mapped: true,
    focusHistoryID: 0,
  };
  const backgroundClaude = {
    address: '0x99999',
    class: 'kitty',
    pid: 99999,
    title: '✳ Claude Code',
    mapped: true,
    focusHistoryID: 1,
  };
  const psOutput = [
    '75462 1 kitty tty1 Sl+ kitty',
    '100 75462 zsh pts/4 Ss zsh',
    '101 100 claude pts/4 Sl+ claude',
    '200 75462 zsh pts/0 Ss zsh',
    '201 200 codex pts/0 Sl+ codex',
    '300 75462 zsh pts/2 Ss zsh',
    '301 300 agy pts/2 Sl+ agy',
    '400 75462 zsh pts/3 Ss zsh',
    '401 400 node pts/3 Sl+ node bin/openapple.js',
  ].join('\n');
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    statTty: (tty) => ({ 'pts/4': 1000, 'pts/0': 3000, 'pts/2': 2000 })[tty] || 0,
    run: async (command, args) => {
      if (command === 'hyprctl' && args.includes('activewindow'))
        return { stdout: JSON.stringify(kittyWindow) };
      if (command === 'hyprctl' && args.includes('clients'))
        return { stdout: JSON.stringify([kittyWindow, backgroundClaude]) };
      if (command === 'ps') return { stdout: psOutput };
      return { stdout: '' };
    },
  });
  // A shell is visible, so an agent in a window of its own is the better choice.
  for (const title of ['~/projects/shop', 'user@laptop: ~', 'zsh', 'node bin/openapple.js']) {
    kittyWindow.title = title;
    assert.equal((await delivery.automatic()).address, '0x99999', title);
  }
  backgroundClaude.mapped = false;
  assert.equal(await delivery.automatic(), null);
  // Codex's spinner says an agent is visible, but not which one.
  kittyWindow.title = '⠋ Polish UI';
  assert.equal((await delivery.automatic()).agent, 'Codex');
  // A renamed Claude session has a plain title.
  kittyWindow.title = 'Polish UI';
  const auto = await delivery.automatic();
  assert.equal(auto.address, '0x75462');
  assert.equal(auto.agent, 'Codex');
  assert.deepEqual(auto.candidates, ['Codex', 'AGY', 'Claude']);
  const requested = await delivery.automatic('claude');
  assert.equal(requested.agent, 'Claude');
  assert.deepEqual(requested.candidates, ['Claude']);
  kittyWindow.title = '✳ Polish UI';
  assert.deepEqual((await delivery.automatic()).candidates, ['Claude']);
  // An idle Codex titles its tab with the project folder, and nothing else.
  delivery.readCwd = (pid) => (pid === 201 ? '/home/user/shop' : '/home/user');
  kittyWindow.title = 'shop';
  assert.deepEqual((await delivery.automatic()).candidates, ['Codex']);
  kittyWindow.title = '~/shop';
  assert.equal(await delivery.automatic(), null);
});

test('a terminal that only mentions an agent is not mistaken for one', () => {
  const named = (title) => agentFor({ class: 'kitty', title });
  for (const title of ['~/claude', '~/claude-app', 'vim CLAUDE.md', '~/src/codex/bin', 'C:\\codex'])
    assert.equal(named(title), null, title);
  assert.equal(named('✳ Fix the Codex adapter'), 'Claude');
  assert.equal(named('◇  Ready (claude)'), 'Gemini');
  assert.equal(named('claude --resume'), 'Claude');
  assert.equal(named('npx @google/gemini-cli'), 'Gemini');
  assert.equal(named('claude-code'), 'Claude');
  assert.equal(named('Ask Claude.'), 'Claude');
});

test('a pty opened by an agent is not counted as another tab', () => {
  const { terminalAgent } = require('../desktop/delivery.cjs');
  const processes =
    '100 123 zsh pts/1 Ss zsh\n101 100 codex pts/1 Sl+ codex\n102 101 bash pts/7 Ss+ bash';
  assert.equal(terminalAgent(123, processes), 'Codex');
});

test('the Kitty that started OpenApple is not asked about other Kitty windows', () => {
  const environment = { KITTY_LISTEN_ON: 'unix:/tmp/other', KITTY_PID: '5', XDG_RUNTIME_DIR: '/x' };
  const delivery = new ChatDelivery({ platform: 'linux', environment });
  assert.equal(delivery.kittySocketFor(5), 'unix:/tmp/other');
  assert.equal(delivery.kittySocketFor(999999999), null);
});

test('a refused feed looks its chat up again and gives the apple back', async () => {
  const { FeedCoordinator } = require('../desktop/feeding.cjs');
  const current = { id: 'one', source: 'desktop' };
  const targets = new Map([['one', { title: 'old title' }]]);
  let shown = 0;
  const feeder = new FeedCoordinator({
    reviews: {
      current,
      decide: async () => {
        throw new Error('Backend operation timed out');
      },
    },
    targets,
    release() {},
    showRequest: async () => shown++,
    delivery: {
      prepare: async () => {
        throw new Error('That chat changed or closed.');
      },
    },
  });
  await assert.rejects(feeder.decide({ id: 'one', outcome: 'approved' }), /changed or closed/);
  assert.equal(targets.size, 0);
  assert.equal(shown, 1);
  // Nothing was saved, so the operator can try again.
  await assert.rejects(feeder.decide({ id: 'one', outcome: 'approved' }), /timed out/);
  assert.equal(shown, 2);
});
