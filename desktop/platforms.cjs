'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { patience } = require('./patience.cjs');

const windowsHelper = (...args) => [
  '-NoProfile',
  '-NonInteractive',
  // Windows clients default to Restricted, which refuses every script file. This applies
  // to this one process only; a Group Policy setting still takes precedence.
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  path.join(__dirname, 'native', 'windows.ps1'),
  ...args,
];

// One long-lived PowerShell answers every request; a fresh one per step costs over a second each.
class WindowsSession {
  constructor(start = spawn) {
    this.start = start;
    this.sequence = 0;
    this.pending = new Map();
  }
  open() {
    const child = this.start('powershell.exe', windowsHelper('serve'), {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let detail = '';
    child.stderr.on('data', (chunk) => (detail = (detail + chunk).slice(-1000)));
    const ended = (error) => {
      if (this.child !== child) return;
      this.child = null;
      const reason = error?.message || detail.trim() || 'it exited';
      for (const { reject } of this.pending.values())
        reject(new Error(`Windows input helper stopped: ${reason}`));
      this.pending.clear();
    };
    child.on('error', ended);
    child.on('close', () => ended());
    child.stdin.on('error', () => {});
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let reply;
      try {
        reply = JSON.parse(line);
      } catch {
        return; // Stray PowerShell output is not a reply.
      }
      const waiting = this.pending.get(reply.id);
      this.pending.delete(reply.id);
      if (reply.error) waiting?.reject(new Error(reply.error));
      else waiting?.resolve(reply.value);
    });
    // Never keep the desktop alive just for the helper.
    for (const handle of [child, child.stdin, child.stdout, child.stderr]) handle.unref?.();
    this.child = child;
  }
  request(action, value, timeout = 10000) {
    if (!this.child) this.open();
    const { child } = this;
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const answered = patience(timeout, () => {
        // Its state is unknown, so end it rather than let late input arrive somewhere else.
        this.child = null;
        this.pending.delete(id);
        child.kill();
        reject(new Error('Windows input helper timed out'));
      });
      const settle = (done) => (result) => {
        answered();
        done(result);
      };
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      child.stdin.write(`${id} ${action} ${Buffer.from(value, 'utf8').toString('base64')}\n`);
    });
  }
}

function nativeAdapter(platform, environment, command, session = null) {
  if (
    platform === 'linux' &&
    !environment.WAYLAND_DISPLAY &&
    !environment.HYPRLAND_INSTANCE_SIGNATURE &&
    environment.DISPLAY
  ) {
    const xdo = (...args) => command('xdotool', args);
    // xdotool 3.20160805, still shipped by Debian 12 and Ubuntu 24.04, cannot read the class.
    const className = (id) =>
      xdo('getwindowclassname', id).catch(async () => {
        const output = await command('xprop', ['-id', id, 'WM_CLASS']);
        return output.match(/"([^"]*)"\s*$/)?.[1] || '';
      });
    const inspect = async (id) => {
      id = id.trim();
      if (!/^\d+$/.test(id)) return null;
      const [pid, app, title] = await Promise.all([
        xdo('getwindowpid', id),
        className(id),
        xdo('getwindowname', id),
      ]);
      return {
        address: id,
        pid: Number(pid.trim()),
        class: app.trim().toLowerCase(),
        title: title.trim(),
        mapped: true,
      };
    };
    // The window manager's own list also has other workspaces and minimized windows.
    const windowIds = async () => {
      const output = await command('xprop', [
        '-root',
        '_NET_CLIENT_LIST_STACKING',
        '_NET_CLIENT_LIST',
      ]).catch(() => '');
      const managed = output.split('\n').find((line) => /0x[0-9a-f]/i.test(line));
      if (managed) return managed.match(/0x[0-9a-f]+/gi).map((id) => String(Number(id)));
      return (await xdo('search', '--onlyvisible', '--name', '.')).trim().split(/\s+/);
    };
    const isActive = async ({ address }) =>
      (await xdo('getactivewindow').catch(() => '')).trim() === address;
    return {
      // Window ids carry a local process id here, so agents can be found without a telling title.
      processes: true,
      // An empty desktop or a panel leaves no usable active window, which is not a failure.
      active: async () => {
        try {
          return await inspect(await xdo('getactivewindow'));
        } catch (error) {
          if (error.code === 'ENOENT') throw error;
          return null;
        }
      },
      // Both sources list the bottom window first; the one on top was used last.
      list: async () =>
        (await Promise.all((await windowIds()).map((id) => inspect(id).catch(() => null))))
          .filter(Boolean)
          .reverse(),
      // Where focus follows the mouse, the window under the pointer can take the keyboard back
      // once, so ask again until it sticks. `--sync` would wait for that forever.
      focus: async (target) => {
        for (let attempt = 0; attempt < 10; attempt++) {
          await xdo('windowactivate', target.address);
          await new Promise((resolve) => setTimeout(resolve, 50));
          if (await isActive(target)) return;
        }
      },
      // xdotool borrows a spare key for characters the keyboard lacks. Terminals need a moment
      // to notice, or the emoji goes missing.
      type: async (message, target) => {
        for (const [index, part] of message.match(/[ -~]+|[^ -~]+/g).entries()) {
          if (index && !(await isActive(target)))
            throw new Error('Focus changed while typing. The message was not submitted.');
          const delay = /[ -~]/.test(part) ? 1 : 60;
          await command(
            'xdotool',
            ['type', '--clearmodifiers', '--delay', String(delay), '--', part],
            2000 + part.length * (delay * 2 + 8),
          );
        }
      },
      enter: () => xdo('key', '--clearmodifiers', 'Return'),
      press: (keys) => xdo('key', '--clearmodifiers', keys.join('+')),
      // GNOME Terminal can be asked directly, and says whether a window has more than one tab.
      tabs: async ({ address }) => {
        const properties = await command('xprop', ['-id', address]);
        const bus = properties.match(/^_GTK_UNIQUE_BUS_NAME.*"(:[\d.]+)"/m)?.[1];
        const place = properties.match(/^_GTK_WINDOW_OBJECT_PATH.*"([\w/]+)"/m)?.[1];
        if (!bus || !place) return null;
        const call = (method, ...args) =>
          command('gdbus', [
            'call',
            '--session',
            '--dest',
            bus,
            '--object-path',
            place,
            '--method',
            `org.gtk.Actions.${method}`,
            'tab-switch-right',
            ...args,
          ]);
        if (!/^\(+true/.test(await call('Describe').catch(() => ''))) return null;
        return async () => {
          await call('Activate', '[]', '{}');
          return true;
        };
      },
    };
  }
  if (!['darwin', 'win32'].includes(platform)) return null;
  const invoke = async (action, value = '') => {
    if (platform === 'darwin')
      return command(
        'osascript',
        ['-l', 'JavaScript', path.join(__dirname, 'native', 'macos.js'), action, value],
        // Waits while macOS asks whether OpenApple may control the terminal.
        60000,
      ).catch((error) => {
        // Show what went wrong, not the whole command.
        const reason = error.stderr?.match(
          /execution error: (?:Error: )*(.+?)(?: \(-?\d+\))?\s*$/s,
        );
        throw reason ? new Error(reason[1]) : error;
      });
    if (session) return session.request(action, value);
    return command(
      'powershell.exe',
      windowsHelper(action, Buffer.from(value, 'utf8').toString('base64')),
      10000,
    );
  };
  return {
    warm: async () => session?.request('active', ''),
    // Window ids carry the terminal's process id, so its agents can be found.
    processes: platform === 'darwin',
    // Windows ties neither windows nor tabs to processes, so its helper does the whole search.
    ...(platform === 'win32' && {
      open: async (pid) => (await invoke('open', JSON.stringify({ pid }))) === 'True',
    }),
    active: async () => JSON.parse(await invoke('active')),
    list: async () => JSON.parse(await invoke('list')),
    focus: (target) => invoke('focus', JSON.stringify(target)),
    type: (message, { address, pid }) =>
      invoke('type', JSON.stringify({ address, pid, text: message })),
    enter: ({ address, pid }) => invoke('enter', JSON.stringify({ address, pid })),
  };
}
module.exports = { nativeAdapter, WindowsSession };
