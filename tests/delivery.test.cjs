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

// Kitty with three tabs behind a window of notes. Tab titles follow what is written to each tty.
function fakeTabs({ tabs = ['zsh', 'Launch video', 'AGY'], ps, app = 'kitty' } = {}) {
  const state = { shown: 0, active: '0x2', pressed: 0, written: [], commands: [] };
  const saved = [...tabs];
  const windows = () => [
    {
      address: '0x1',
      pid: 70,
      class: app,
      title: /wezterm/.test(app)
        ? `[${state.shown + 1}/${tabs.length}] ${tabs[state.shown]}`
        : tabs[state.shown],
      mapped: true,
      focusHistoryID: 1,
    },
    { address: '0x2', pid: 90, class: 'notes', title: 'Notes', mapped: true, focusHistoryID: 0 },
  ];
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { HYPRLAND_INSTANCE_SIGNATURE: 'test' },
    writeTty: (tty, text) => {
      state.written.push([tty, text]);
      const tab = Number(tty.split('/')[1]);
      if (text === '\x1b[23;2t') {
        if (!/ghostty|wezterm/.test(app)) tabs[tab] = saved[tab];
      } else if (text.startsWith('\x1b]2;')) tabs[tab] = text.slice(4, -1);
    },
    run: async (command, args) => {
      state.commands.push(command);
      if (command === 'ps')
        return {
          stdout:
            ps ??
            [
              '70 1 kitty tty1 Sl kitty',
              '80 70 zsh pts/0 Ss+ zsh',
              '81 70 claude pts/1 Sl+ claude',
              '82 81 python pts/1 Sl+ python -m openapple.server',
              '83 70 agy pts/2 Sl+ agy',
            ].join('\n'),
        };
      if (command === 'wtype') {
        assert.deepEqual(args, '-M ctrl -M shift -k Right -m ctrl -m shift'.split(' '));
        assert.equal(state.active, '0x1');
        state.pressed++;
        state.shown = (state.shown + 1) % tabs.length;
      }
      if (args[0] === 'dispatch') state.active = args.at(-1).split(':')[1];
      if (args[1] === 'clients') return { stdout: JSON.stringify(windows()) };
      if (args[1] === 'activewindow')
        return { stdout: JSON.stringify(windows().find((w) => w.address === state.active)) };
      return { stdout: 'ok' };
    },
  });
  // Not the real terminals of the computer that runs this.
  delivery.statTty = (tty) => (tty === 'pts/1' ? 2 : 1);
  return { delivery, state, tabs };
}

test('an asking agent in a hidden tab is brought to the front and keeps its title', async () => {
  const { delivery, state, tabs } = fakeTabs();
  assert.equal(await delivery.openChat(82), true);
  assert.deepEqual([state.active, state.shown, state.pressed], ['0x1', 1, 1]);
  assert.deepEqual(tabs, ['zsh', 'Launch video', 'AGY']);
  assert.ok(state.written.every(([tty]) => tty === 'pts/1'));
  // Now it is showing already, so no key is needed.
  state.active = '0x2';
  assert.equal(await delivery.openChat(82), true);
  assert.deepEqual([state.active, state.pressed], ['0x1', 1]);
});

test('Ghostty, which cannot bring titles back, is not left with made-up ones', async () => {
  for (const [shown, titles] of [
    [1, ['Notes for later', 'Launch video', 'AGY']],
    [0, ['Notes for later', 'Claude', 'AGY']],
  ]) {
    const { delivery, state, tabs } = fakeTabs({
      app: 'com.mitchellh.ghostty',
      tabs: ['Notes for later', 'Launch video', 'Tidy up'],
    });
    state.active = '0x1';
    state.shown = shown;
    assert.equal((await delivery.automatic()).agent, 'Claude');
    assert.deepEqual(tabs, titles);
  }
});

test('an agent that asks in Ghostty is not left with a made-up title either', async () => {
  for (const [shown, title] of [
    [1, 'Launch video'], // In front, so its title is known.
    [0, 'Claude'],
  ]) {
    const { delivery, state, tabs } = fakeTabs({ app: 'com.mitchellh.ghostty' });
    state.shown = shown;
    assert.equal(await delivery.openChat(82), true);
    assert.deepEqual(tabs, ['zsh', title, 'AGY']);
  }
});

test('WezTerm, which numbers its tabs and forgets titles, keeps the ones agents set', async () => {
  const tabs = () => ['Notes for later', 'Launch video', 'Tidy up'];
  const fed = fakeTabs({ app: 'org.wezfurlong.wezterm', tabs: tabs() });
  fed.state.active = '0x1';
  fed.state.shown = 1;
  assert.equal((await fed.delivery.automatic()).agent, 'Claude');
  assert.deepEqual(fed.tabs, ['Notes for later', 'Launch video', 'AGY']);
  const asked = fakeTabs({ app: 'org.wezfurlong.wezterm', tabs: tabs() });
  asked.state.shown = 1;
  assert.equal(await asked.delivery.openChat(82), true);
  assert.deepEqual(asked.tabs, tabs());
});

test('the visible tab decides whose name is on a hand-fed apple, not the busiest agent', async () => {
  const { delivery, state, tabs } = fakeTabs();
  delivery.statTty = (tty) => (tty === 'pts/2' ? 9 : 1); // AGY was busy last.
  state.active = '0x1';
  state.shown = 1;
  const target = await delivery.automatic();
  assert.deepEqual([target.agent, target.title], ['Claude', 'Launch video']);
  assert.deepEqual(target.candidates, ['Claude', 'AGY']);
  assert.deepEqual([tabs, state.pressed], [['zsh', 'Launch video', 'AGY'], 0]);
  // An apple for one agent is not typed into another one's tab.
  assert.equal(await delivery.automatic('AGY'), null);
});

test('an asking agent in a window of its own needs no search', async () => {
  const { delivery, state } = fakeTabs({
    tabs: ['Launch video'],
    ps: '70 1 kitty ? Sl kitty\n81 70 claude pts/0 Sl+ claude\n82 81 python ? Sl python',
  });
  assert.equal(await delivery.openChat(82), true);
  assert.deepEqual([state.active, state.pressed, state.written.length], ['0x1', 0, 0]);
});

test('an asking agent without a window, such as one in tmux, changes nothing', async () => {
  const { delivery, state } = fakeTabs({
    ps: '60 1 tmux: server ? Ss tmux\n81 60 claude pts/9 Sl+ claude\n82 81 python pts/9 Sl+ python',
  });
  assert.equal(await delivery.openChat(82), false);
  assert.equal(await delivery.openChat(12345), false);
  assert.deepEqual([state.active, state.pressed, state.written.length], ['0x2', 0, 0]);
});

test('Konsole is asked which agent is showing', async () => {
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { DISPLAY: ':0' },
    readEnvironment: (pid) =>
      `KONSOLE_DBUS_SERVICE=:1.7\0KONSOLE_DBUS_SESSION=/Sessions/${pid - 80}\0KONSOLE_DBUS_WINDOW=/Windows/1\0`,
    run: async (command, args) => {
      const replies = {
        getactivewindow: '41',
        search: '41',
        getwindowname: 'demo : node — Konsole',
        getwindowclassname: 'konsole',
        getwindowpid: '70',
      };
      if (command === 'ps')
        return {
          stdout:
            '70 1 konsole ? Sl konsole\n81 70 claude pts/1 Sl+ claude\n82 70 codex pts/2 Sl+ codex',
        };
      if (command === 'dbus-send' && args.at(-1).endsWith('currentSession'))
        return { stdout: 'method return\n   int32 1\n' };
      return { stdout: replies[args[0]] ?? '' };
    },
  });
  delivery.statTty = (tty) => (tty === 'pts/2' ? 9 : 1); // Codex was busy last.
  assert.equal((await delivery.automatic()).agent, 'Claude');
  assert.equal(await delivery.automatic('Codex'), null);
});

test('Konsole is asked for the tab of the asking agent', async () => {
  const calls = [];
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { DISPLAY: ':1' },
    readEnvironment: (pid) =>
      pid === 81
        ? 'A=1\0KONSOLE_DBUS_SERVICE=:1.7\0KONSOLE_DBUS_SESSION=/Sessions/3\0KONSOLE_DBUS_WINDOW=/Windows/1\0'
        : '',
    run: async (command, args) => {
      calls.push([command, ...args]);
      const answers = {
        getactivewindow: '5',
        getwindowpid: '70',
        getwindowname: 'demo : claude — Konsole',
        getwindowclassname: 'konsole',
        '-root': '_NET_CLIENT_LIST(WINDOW): window id # 0x5',
        '-eo':
          '70 1 konsole ? Sl konsole\n81 70 claude pts/1 Sl+ claude\n84 70 bash pts/2 Ss+ bash',
      };
      return { stdout: answers[args[0]] ?? '' };
    },
  });
  assert.equal(await delivery.openChat(81), true);
  const [sent] = calls.filter(([command]) => command === 'dbus-send');
  assert.deepEqual(sent.slice(-4), [
    '--dest=:1.7',
    '/Windows/1',
    'org.kde.konsole.Window.setCurrentSession',
    'int32:3',
  ]);
});

// One terminal process with a window of notes in front and the chat in a hidden tab of the other.
function twoWindows(app, gnome) {
  const sent = [];
  let title = 'other chat';
  let mark = '';
  let active = '8';
  const delivery = new ChatDelivery({
    platform: 'linux',
    environment: { DISPLAY: ':99' },
    writeTty: (_tty, text) => {
      if (text.startsWith('\x1b]2;')) mark = text.slice(4, -1);
      if (title.startsWith('OpenApple') && text === '\x1b[23;2t') title = 'Launch video';
    },
    run: async (command, args) => {
      const id = ['7', '8'].find((item) => args.includes(item));
      if (command === 'gdbus') {
        const several = args.includes('/org/gnome/Terminal/window/7');
        if (args.some((arg) => arg.endsWith('.Describe')))
          return { stdout: `((${several}, '', []),)` };
        assert.ok(several, 'switched tabs in the wrong window');
        sent.push('switch');
        title = mark;
      }
      if (args[0] === 'key') sent.push(args.at(-1));
      if (args[0] === 'windowactivate') active = args.at(-1);
      const answers = {
        getactivewindow: () => active,
        getwindowpid: () => '70',
        getwindowname: () => (id === '7' ? title : 'Notes'),
        getwindowclassname: () => app,
        '-root': () => '_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x7, 0x8',
        '-id': () =>
          gnome
            ? `_GTK_WINDOW_OBJECT_PATH(UTF8_STRING) = "/org/gnome/Terminal/window/${id}"\n_GTK_UNIQUE_BUS_NAME(UTF8_STRING) = ":1.11"`
            : '',
        '-eo': () =>
          '70 1 term ? Sl term\n71 70 claude pts/1 Sl+ claude\n72 70 codex pts/2 Sl+ codex\n73 70 vim pts/3 Sl+ vim',
      };
      return { stdout: answers[args[0]]?.() ?? '' };
    },
  });
  return { delivery, sent, active: () => active, title: () => title };
}

test('GNOME Terminal is asked to switch tabs, and only in a window that has several', async () => {
  const { delivery, sent, active, title } = twoWindows('gnome-terminal', true);
  assert.equal(await delivery.openChat(71), true);
  assert.deepEqual([active(), title(), sent], ['7', 'Launch video', ['switch']]);
});

test('no key is pressed when a terminal does not say which window has the hidden tab', async () => {
  const { delivery, sent, active } = twoWindows('xfce4-terminal', false);
  assert.equal(await delivery.openChat(71), false);
  assert.deepEqual([active(), sent], ['8', []]);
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

// Real `ps` output from macOS: a path for a name, cut off, and "??" for no tty.
const macProcesses = `
    1     0 /sbin/launchd    ??       Ss   /sbin/launchd
  407     1 /System/Applicat ??       S    /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
  500     1 /Applications/My ??       S    /Applications/My App.app/Contents/MacOS/My App --flag
  441   407 login            ttys000  Ss   login -pf tester
  447   441 -zsh             ttys000  S    -zsh
  460   447 node             ttys000  S+   node /usr/local/bin/claude
  461   460 /Users/me/.opena ttys000  S+   /Users/me/.openapple/runtime/bin/python -m openapple.server
  541   407 login            ttys001  Ss   login -pf tester
  547   541 -zsh             ttys001  S    -zsh
  560   547 /usr/local/lib/n ttys001  S+   /usr/local/lib/node_modules/@openai/codex/bin/codex
  641   407 login            ttys002  Ss   login -pf tester
  647   641 -zsh             ttys002  S+   -zsh
  741   407 login            ttys003  Ss   login -pf tester
  747   741 -zsh             ttys003  S    -zsh
  760   747 ssh              ttys003  S+   ssh build
  800     1 iTermServer-3.6. ??       Ss   /Users/me/Library/Application Support/iTerm2/iTermServer-3.6.11 socket
  841   800 login            ttys004  Ss   /usr/bin/login -fpl tester /Applications/iTerm.app/ShellLauncher
  847   841 -zsh             ttys004  S    -zsh
  860   847 claude           ttys004  S+   claude
  900   447 kitty            ttys000  S    /Applications/kitty.app/Contents/MacOS/kitty
  947   900 -zsh             ttys005  Ss   -zsh
  960   947 codex            ttys005  S+   codex
`;
function macDelivery(tabs) {
  const focused = [];
  const delivery = new ChatDelivery({
    platform: 'darwin',
    environment: {},
    run: async (command, args) => {
      if (command === 'ps') return { stdout: macProcesses };
      const [action, value] = args.slice(-2);
      if (action === 'focus') {
        const target = JSON.parse(value);
        focused.push(target.address);
        tabs.sort((a, b) => (b.address === target.address) - (a.address === target.address));
      }
      const answer = { list: tabs, active: tabs[0] }[action];
      return { stdout: answer ? JSON.stringify(answer) : '' };
    },
  });
  return { delivery, focused };
}
const macTab = (tty, title) => ({
  address: `407:/dev/${tty}`,
  pid: 407,
  class: 'terminal',
  title,
  mapped: true,
  tty,
});

test('macOS tabs are matched to their agent by tty, whatever the title says', async () => {
  const claude = macTab('ttys000', '✳ Fix the Codex adapter');
  const codex = macTab('ttys001', 'demo');
  const shell = macTab('ttys002', 'claude');
  assert.equal((await macDelivery([claude, codex, shell]).delivery.automatic()).agent, 'Claude');
  assert.equal((await macDelivery([codex, claude, shell]).delivery.automatic()).agent, 'Codex');
  // A shell is never fed, even when an old title still names an agent.
  const { delivery } = macDelivery([shell, codex, claude]);
  assert.equal(await delivery.focused(), null);
  assert.equal((await delivery.automatic()).address, codex.address);
  assert.equal((await delivery.automatic('Claude')).address, claude.address);
  assert.equal(await delivery.automatic('Gemini'), null);
});

test('looking for a chat takes no longer with many windows open', async () => {
  const lookups = async (count) => {
    const shells = Array.from({ length: count }, (_, i) => macTab(`ttys1${i}`, 'zsh'));
    const { delivery } = macDelivery(shells);
    let lists = 0;
    const windows = delivery.windows.bind(delivery);
    delivery.windows = () => (lists++, windows());
    assert.equal(await delivery.automatic(), null);
    return lists;
  };
  assert.equal(await lookups(30), await lookups(2));
});

test('a macOS chat may be renamed before the click, but not replaced by a shell', async () => {
  const tabs = [macTab('ttys001', 'demo'), macTab('ttys000', 'Claude Code')];
  const { delivery } = macDelivery(tabs);
  const claude = await delivery.automatic('Claude');
  tabs[1] = macTab('ttys000', '✳ Fix the parser');
  await delivery.prepare(claude);
  assert.equal(delivery.same(macTab('ttys000', 'Claude Code'), claude), false);
});

test('a macOS agent that asks for an apple gets its own tab brought forward', async () => {
  const tabs = () => [macTab('ttys002', ''), macTab('ttys001', 'demo'), macTab('ttys000', 'task')];
  const { delivery, focused } = macDelivery(tabs());
  assert.equal(await delivery.openChat(461), true);
  assert.deepEqual(focused, ['407:/dev/ttys000']);
  const closed = macDelivery(tabs().slice(0, 2));
  assert.equal(await closed.delivery.openChat(461), false);
  assert.deepEqual(closed.focused, []);
});

test('macOS tabs of a restored iTerm2, and chats on another machine, are found too', async () => {
  // The new iTerm2 took over a tab from the last one, whose helper now belongs to nobody.
  const restored = { ...macTab('ttys004', 'task'), address: '999:/dev/ttys004', pid: 999 };
  const { delivery, focused } = macDelivery([macTab('ttys002', ''), restored]);
  assert.equal((await delivery.automatic()).address, restored.address);
  assert.equal(await delivery.openChat(860), true);
  assert.deepEqual(focused, [restored.address]);

  const remote = async (title) => macDelivery([macTab('ttys003', title)]).delivery.automatic();
  assert.equal((await remote('✳ Claude Code')).agent, 'Claude');
  assert.equal(await remote('me@build: ~/claude'), null);
});

test('a macOS terminal started from another one is brought forward itself', async () => {
  const kitty = { address: '900:7', pid: 900, class: 'kitty', title: 'demo', mapped: true };
  const { delivery, focused } = macDelivery([macTab('ttys000', 'task'), kitty]);
  assert.equal(await delivery.openChat(960), true);
  assert.deepEqual(focused, [kitty.address]);
});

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

test('a title that mentions another agent does not put its name on the apple', async () => {
  const fed = async (title, ps, background) => {
    const windows = [{ id: '7', pid: 70, class: 'kitty', title }];
    if (background) windows.push({ id: '9', pid: 90, class: 'firefox', title: 'News' });
    const { delivery } = fakeX11(windows, { ps });
    return (await delivery.automatic())?.agent;
  };
  const codex = '81 70 codex pts/1 Sl+ codex';
  const shell = '\n82 70 zsh pts/2 Ss+ zsh';
  for (const background of [false, true]) {
    assert.equal(await fed('Compare Claude and Codex', codex, background), 'Codex');
    assert.equal(await fed('Port the Claude prompt', codex + shell, background), 'Codex');
    // An agent elsewhere is not among the processes here, so only its title tells.
    for (const [name, args] of [
      ['ssh', 'ssh server'],
      ['tmux:', 'tmux attach'],
      ['docker', 'docker exec -it box claude'],
    ])
      assert.equal(
        await fed('Claude Code', `${codex}\n82 70 ${name} pts/2 Sl+ ${args}`, background),
        'Claude',
      );
    assert.equal(await fed('Claude Code', '82 70 ssh pts/2 Sl+ ssh server', background), 'Claude');
  }
  // Windows finds the agent by its process as well.
  const window = { class: 'windowsterminal', title: 'Compare Claude and Codex', agent: 'codex' };
  assert.equal(agentFor(window), 'Codex');
});

test('of two tabs whose titles mention both agents, the visible one gets its own name', async () => {
  for (const shown of [1, 2]) {
    const tabs = ['zsh', 'Compare Claude and AGY', 'Compare AGY and Claude'];
    const { delivery, state } = fakeTabs({ tabs });
    state.shown = shown;
    for (const active of ['0x1', '0x2']) {
      state.active = active;
      assert.equal((await delivery.automatic()).agent, shown === 1 ? 'Claude' : 'AGY');
      assert.deepEqual(tabs, ['zsh', 'Compare Claude and AGY', 'Compare AGY and Claude']);
    }
  }
  const swapped = fakeTabs({ tabs: ['zsh', 'Ask AGY', 'Ask Claude'] });
  swapped.state.shown = 1;
  swapped.state.active = '0x1';
  assert.equal((await swapped.delivery.automatic()).agent, 'Claude');
});

test('a title that mentions an agent never sends an apple to another window', async () => {
  const ps = '71 70 codex pts/1 Sl+ codex\n72 70 zsh pts/2 Ss+ zsh\n91 90 claude pts/5 Sl+ claude';
  const codex = { id: '7', pid: 70, class: 'gnome-terminal', title: 'Port the Claude prompt' };
  const shell = { id: '8', pid: 70, class: 'gnome-terminal', title: 'Weekly notes' };
  const claude = { id: '9', pid: 90, class: 'kitty', title: 'Launch video' };
  const news = { id: '6', pid: 60, class: 'firefox', title: 'News' };
  const fed = async (...windows) => {
    const target = await fakeX11(windows, { ps }).delivery.automatic();
    return [target.agent, target.address];
  };
  assert.deepEqual(await fed(claude, shell, codex), ['Codex', '7']);
  assert.deepEqual(await fed(codex, shell, news), ['Codex', '7']);
  // Codex's tab is the visible one, so an apple for Claude has no place there.
  const { delivery, state } = fakeTabs({ tabs: ['zsh', 'Ask AGY', 'Compare Claude and AGY'] });
  state.shown = 2;
  assert.equal(await delivery.automatic('Claude'), null);
});

test('other programs in the terminal do not make a misleading title right', async () => {
  const windows = [{ id: '7', pid: 70, class: 'kitty', title: 'Compare Claude and Codex' }];
  for (const program of ['vim', 'npm run dev', 'htop']) {
    const ps = `81 70 codex pts/1 Sl+ codex\n82 70 x pts/2 S+ ${program}`;
    assert.equal((await fakeX11(windows, { ps }).delivery.automatic()).agent, 'Codex', program);
  }
});

test('a failing process list leaves the title to tell', async () => {
  const { delivery } = fakeX11([{ id: '7', pid: 70, class: 'kitty', title: 'Claude Code' }]);
  const { run } = delivery;
  delivery.run = async (command, args, options) => {
    if (command === 'ps') throw new Error('ps failed');
    return run(command, args, options);
  };
  assert.equal((await delivery.automatic()).agent, 'Claude');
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

test('an answer that arrived while the app stood still is not a timeout', async () => {
  const { spawn } = require('node:child_process');
  const { patience } = require('../desktop/patience.cjs');
  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready')"]);
  const outcome = new Promise((resolve) => {
    const answered = patience(300, () => resolve('timed out'));
    child.stdout.once('data', () => {
      answered();
      resolve('answered');
    });
  });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  assert.equal(await outcome, 'answered');
  assert.equal(
    await new Promise((resolve) => patience(50, () => resolve('timed out'))),
    'timed out',
  );
});
