/* Executed by osascript's JavaScript for Automation, never by Electron. */
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
// The bridge refuses the text buffer under this function's own declaration.
ObjC.bindFunction('CGEventKeyboardSetUnicodeString', [
  'void',
  ['void *', 'unsigned long', 'void *'],
]);

const TERMINALS = {
  'com.apple.Terminal': 'terminal',
  'com.googlecode.iterm2': 'iterm2',
  'net.kovidgoyal.kitty': 'kitty',
  'org.alacritty': 'alacritty',
  'io.alacritty': 'alacritty',
  'com.mitchellh.ghostty': 'ghostty',
  'com.github.wez.wezterm': 'wezterm',
};

function app(running) {
  const id = ObjC.unwrap(running.bundleIdentifier);
  return TERMINALS[id]
    ? { id, class: TERMINALS[id], pid: Number(running.processIdentifier) }
    : null;
}
const frontmost = () => app($.NSWorkspace.sharedWorkspace.frontmostApplication);
const running = () =>
  ObjC.unwrap($.NSWorkspace.sharedWorkspace.runningApplications).map(app).filter(Boolean);

const record = ({ pid, class: name }, key, title, tty) => ({
  address: `${pid}:${key}`,
  pid,
  class: name,
  title: title || '',
  mapped: true,
  ...(tty && { tty: tty.replace(/^\/dev\//, '') }),
});

// Terminal and iTerm2 say which tty each tab has. A tab or pane counts as a window here.
// The first one is in front.
const chats = {
  terminal: (owner) =>
    Application(owner.id)
      .windows()
      .map((window) => {
        const show = () => {
          if (window.miniaturized()) window.miniaturized = false;
          window.frontmost = true;
        };
        try {
          const tab = window.selectedTab();
          // A finished tab stays open and keeps its tty, which a newer tab may have by now.
          if (tab.processes().length)
            return { ...record(owner, tab.tty(), tab.customTitle(), tab.tty()), show };
        } catch {
          // The settings window has no tab.
        }
        return { ...record(owner, `window ${window.id()}`, '', 'none'), show };
      }),
  iterm2: (owner) =>
    Application(owner.id)
      .windows()
      .flatMap((window) => {
        const current = window.currentSession().tty();
        const panes = window.tabs().flatMap((tab) =>
          tab.sessions().map((session) => {
            const show = () => {
              window.select();
              tab.select();
              session.select();
            };
            return { ...record(owner, session.tty(), session.name(), session.tty()), show };
          }),
        );
        const shown = panes.findIndex(({ address }) => address === `${owner.pid}:${current}`);
        return [...panes.splice(shown, 1), ...panes];
      }),
};

// The tab that gets the keys right now. Asked before every key, so it has to be quick.
const typingTo = {
  terminal: (terminal) => terminal.frontmost() && terminal.windows[0].selectedTab.tty(),
  iterm2: (terminal) => terminal.frontmost() && terminal.currentWindow.currentSession.tty(),
};

// Other terminals are read through Accessibility, which has no lasting name for a window.
// The window server has one, so match the two by place and size; both list the front one first.
function accessible(owner) {
  allowed();
  const all = ObjC.deepUnwrap(
    ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, $.kCGNullWindowID)),
  ).filter((window) => window.kCGWindowOwnerPID === owner.pid && window.kCGWindowLayer === 0);
  const process = Application('System Events').applicationProcesses.whose({
    unixId: owner.pid,
  })()[0];
  return (process ? process.windows() : []).flatMap((window) => {
    const [x, y] = window.position();
    const [width, height] = window.size();
    const index = all.findIndex(({ kCGWindowBounds: bounds }) => {
      const same = (a, b) => Math.abs(Number(a) - b) < 2;
      return (
        same(bounds.X, x) &&
        same(bounds.Y, y) &&
        same(bounds.Width, width) &&
        same(bounds.Height, height)
      );
    });
    if (index < 0) return [];
    const [{ kCGWindowNumber: number }] = all.splice(index, 1);
    const show = () => window.actions.byName('AXRaise').perform();
    return [{ ...record(owner, number, window.name()), show }];
  });
}
// The window on top right now, of all and of one app. Unlike the frontmost app, this does not go
// stale in a script.
function onTop(pid) {
  const shown = $.CGWindowListCopyWindowInfo(
    $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,
    $.kCGNullWindowID,
  );
  const all = ObjC.deepUnwrap(ObjC.castRefToObject(shown)).filter(
    (window) => window.kCGWindowLayer === 0,
  );
  const own = all.find((window) => window.kCGWindowOwnerPID === pid);
  return { any: all[0]?.kCGWindowNumber, own: `${pid}:${own?.kCGWindowNumber}` };
}
const windows = (owner) => (chats[owner.class] || accessible)(owner);

const blocked = (page) =>
  new Error(
    `macOS is keeping OpenApple away from your terminal. Turn on the app you started OpenApple from in System Settings > Privacy & Security > ${page}.`,
  );
function allowed() {
  if ($.AXIsProcessTrusted()) return;
  // Shows the system's own request, which leads to the right settings page.
  $.AXIsProcessTrustedWithOptions($({ AXTrustedCheckOptionPrompt: true }));
  throw blocked('Accessibility');
}

function post(code, text) {
  for (const down of [true, false]) {
    const event = $.CGEventCreateKeyboardEvent($(), code, down);
    $.CGEventSetFlags(event, 0); // Ignore keys that are being held down.
    if (text) {
      const data = $(text).dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
      $.CGEventKeyboardSetUnicodeString(event, text.length, data.bytes);
    }
    $.CGEventPost($.kCGSessionEventTap, event);
  }
  delay(0.004);
}

function run(request) {
  try {
    return answer(request);
  } catch (error) {
    throw error.errorNumber === -1743 ? blocked('Automation') : error;
  }
}
function answer([action, value]) {
  if (action === 'list') {
    let failure;
    const found = running().flatMap((owner) => {
      try {
        return windows(owner);
      } catch (error) {
        // One terminal that cannot be read should not hide the others.
        console.log(`${owner.class}: ${error.message}`);
        failure = error;
        return [];
      }
    });
    if (failure && !found.length) throw failure;
    return JSON.stringify(found);
  }
  if (action === 'active') {
    const owner = frontmost();
    return JSON.stringify((owner && windows(owner)[0]) || null);
  }
  const target = JSON.parse(value);
  if (action === 'focus') {
    const owner = running().find(({ pid }) => pid === target.pid);
    if (!owner) throw new Error('Terminal closed');
    const window = windows(owner).find(({ address }) => address === target.address);
    if (!window) throw new Error('Terminal window closed');
    window.show();
    Application(owner.id).activate();
  } else if (action === 'type' || action === 'enter') {
    allowed();
    // Checked in the process that types, so a focus change cannot slip in between.
    const owner = frontmost();
    if (owner?.pid !== target.pid) throw new Error('Focus changed; nothing typed');
    const current = typingTo[owner.class];
    const terminal = current && Application(owner.id);
    const first = !current && onTop(owner.pid).any; // Another app may always keep one on top.
    const type = (...key) => {
      // A window or tab that comes to the front mid-message must not receive the rest.
      if (current && `${owner.pid}:${current(terminal)}` !== target.address)
        throw new Error('Focus changed; stopped typing');
      if (!current) {
        const top = onTop(owner.pid);
        if (top.own !== target.address || top.any !== first)
          throw new Error('Focus changed; stopped typing');
      }
      post(...key);
    };
    if (action === 'enter') type(36);
    else for (const character of target.text) type(0, character);
  } else throw new Error('Unknown delivery action');
  return '';
}
