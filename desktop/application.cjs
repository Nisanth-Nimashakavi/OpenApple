'use strict';
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  nativeImage,
  screen,
  dialog,
} = require('electron');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const { trayMenu } = require('./menu.cjs');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { Backend } = require('./backend.cjs');
const { credentials, startBridge } = require('./bridge.cjs');
const { Reviews } = require('./reviews.cjs');
const { pythonBinary } = require('./runtime.cjs');
const { ChatDelivery } = require('./delivery.cjs');
const chatDelivery = new ChatDelivery();
const { FeedCoordinator } = require('./feeding.cjs');
let feeder;
let varieties = [];
let choice = ''; // The apple pinned in the tray menu; empty matches the work.
const manualTargets = new Map();
const origins = new Map(); // The process behind each agent's request.

let window, tray, trayOptions, backend, server, reviews, expiryTimer;
let stopping = false;
let startupComplete = false;
let appleWanted = !process.argv.includes('--tray-only') && !process.argv.includes('--daemon');
const directory = process.env.OPENAPPLE_DATA_DIR || path.join(os.homedir(), '.openapple');
const port = Number(process.env.OPENAPPLE_PORT || 52199);
const rendererURL = pathToFileURL(path.join(root, 'overlay.html')).href;

function trusted(event) {
  return (
    window &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === rendererURL
  );
}

function makeFocusable() {
  window.setFocusable(true);
  // On Windows that call also puts the overlay back in the taskbar.
  window.setSkipTaskbar(true);
}

// Windows leaves the keyboard with the hidden overlay, so hand it back to the window behind it.
let behind = null;
function conceal(typing = false) {
  const focused = window.isFocused();
  const previous = focused && behind;
  behind = null;
  window.hide();
  // macOS only does so when the whole app hides.
  if (process.platform === 'darwin' && focused && !typing) app.hide();
  if (previous) chatDelivery.adapter.focus(previous).catch((error) => console.error(error.message));
}

// Other Wayland compositors do not say where the pointer is, and Electron reports 0,0 instead.
// Null tells the overlay to trust the last position it saw itself.
async function pointer() {
  const cursor = await chatDelivery.cursor().catch(() => null);
  if (cursor) return cursor;
  if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY) return null;
  return screen.getCursorScreenPoint();
}

function reveal(cursor) {
  window.setIgnoreMouseEvents(false);
  makeFocusable();
  window.setBounds(screen.getDisplayNearestPoint(cursor || screen.getCursorScreenPoint()).bounds);
  if (process.platform === 'darwin') app.show();
  window.show();
  window.focus();
  // Windows refuses focus requests from a background app. Without this, Escape would reach the
  // terminal, where it interrupts the agent instead of dropping the apple.
  if (process.platform === 'win32')
    chatDelivery.adapter
      .focus({ address: String(window.getNativeWindowHandle().readInt32LE()) })
      .catch((error) => console.error(error.message));
}

async function findChat(agent) {
  try {
    return await chatDelivery.automatic(agent);
  } catch (error) {
    // Without this permission no chat is ever found, so say how to give it.
    if (/Privacy & Security/.test(error.message)) await report(error);
    return null;
  }
}

async function showRequest(request, count) {
  if (request.source !== 'mcp') {
    const target = manualTargets.get(request.id) || (await findChat(request.agent));
    if (target) {
      request = await backend.call('assign', {
        request_id: request.id,
        agent: target.agent,
        recipient: target.label.slice(0, 1000),
      });
      manualTargets.set(request.id, target);
      reviews.current = request;
    }
  }
  // Once per request, so an apple that comes back after an error does not move the user again.
  const origin = origins.get(request.id);
  origins.delete(request.id);
  if (origin) await chatDelivery.openChat(origin).catch((error) => console.error(error.message));
  await chatDelivery
    .styleOverlay('OpenApple feeder')
    .catch((error) => console.error(error.message));
  // The overlay would cover an open message and take the clicks meant for it.
  if (message && process.platform !== 'darwin') {
    held = true;
    await message;
    held = false;
  }
  const cursor = await pointer();
  if (process.platform === 'win32' && !window.isVisible())
    behind = await chatDelivery.active().catch(() => null);
  reveal(cursor);
  await chatDelivery
    .positionOverlay(process.pid, 'OpenApple feeder', window.getBounds())
    .catch((error) => console.error(error.message));
  await menu();
  window.webContents.send('review', {
    ...request,
    candidates: manualTargets.get(request.id)?.candidates || [],
    queueCount: count,
    variety: choice || request.variety,
    varieties: varieties.map((v) => v.name),
    delivery: request.source === 'mcp' ? 'mcp' : 'chat',
    cursor,
    bounds: window.getBounds(),
    muted: ['0', 'false', 'no'].includes((process.env.OPENAPPLE_SOUND || '1').toLowerCase()),
  });
}

// A double click on the tray must not serve two apples.
let summoning = null;
function manualReview() {
  summoning ||= summonApple().finally(() => {
    summoning = null;
  });
  return summoning;
}

async function summonApple() {
  // While the last apple is still being celebrated, the next one waits its turn.
  if (window.isVisible() && (reviews.current || !reviews.paused)) {
    window.webContents.send('drop-apple');
    return;
  }
  const waiting = await backend.call('pending');
  if (reviews.current) {
    // It may still be on its way to the screen. If showing it failed, try again.
    await reviews.refresh();
    if (reviews.current && !window.isVisible()) await showRequest(reviews.current, 1);
    return;
  }
  if (waiting.length) {
    await reviews.refresh();
    return;
  }
  // If this fails, showing the request tries again, and says why.
  const target = await chatDelivery.automatic().catch(() => null);
  const request = await backend.call('create', {
    task: 'Good job on the task!',
    agent: target?.agent || 'Agent',
    variety: await backend.call('suggest', { work: target?.title || '' }),
    source: 'desktop',
    recipient: target?.label.slice(0, 1000) || '',
  });
  if (target) manualTargets.set(request.id, target);
  await reviews.refresh();
}

async function choose(name) {
  choice = await backend.call('choose', { variety: name });
  if (reviews.current) window.webContents.send('variety', choice || reviews.current.variety);
  await menu();
}

async function menu() {
  if (!tray) return;
  const state = await backend.call('snapshot');
  tray.setToolTip(
    `OpenApple - ${state.total_apples} apple${state.total_apples === 1 ? '' : 's'} fed! Click to feed Claude/Gemini/AGY/Codex`,
  );
  trayOptions = Menu.buildFromTemplate(
    trayMenu({
      total: state.total_apples,
      varieties,
      choice,
      feed: () => manualReview().catch(report),
      choose: (name) => choose(name).catch(report),
      quit: () => app.quit(),
    }),
  );
  // On macOS a menu set here would also open on the click that asks for an apple.
  if (process.platform !== 'darwin') tray.setContextMenu(trayOptions);
}

// showErrorBox is modal and synchronous on Linux: it freezes the main loop, so backend
// replies go unread, pending calls time out, and each timeout opened another box.
// Use the async dialog and keep at most one on screen.
let reporting = false;
let message = null; // Settles when the open message is closed.
let held = false; // Whether an apple waits for that.
// The overlay lies over a message that belongs to no window, and takes every click meant for it.
// Without one, macOS also freezes the whole app until the message is closed.
function dialogParent() {
  if (process.platform === 'win32') return window?.isVisible() ? window : null;
  if (process.platform !== 'darwin') return null;
  const parent = new BrowserWindow({ width: 280, height: 1, frame: false, transparent: true });
  parent.setAlwaysOnTop(true, 'screen-saver', 1);
  parent.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  app.show();
  parent.focus();
  return parent;
}
function report(error) {
  console.error(error.message);
  if (!app.isReady() || reporting) return Promise.resolve();
  reporting = true;
  const options = {
    type: 'error',
    title: 'Error',
    message: 'OpenApple needs attention',
    detail: error.message,
    buttons: ['Ok'],
  };
  // Linux window managers may still raise the overlay over the message, so put it away there.
  const aside = process.platform === 'linux' && window?.isVisible();
  if (aside) window.hide();
  const parent = dialogParent();
  const answer = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  message = answer
    .catch((failure) => console.error(failure.message))
    .finally(() => {
      reporting = false;
      message = null;
      if (process.platform === 'darwin') {
        parent.destroy();
        if (!window?.isVisible()) app.hide(); // The terminal gets its keyboard back.
      }
      if (aside && reviews.current && !held)
        showRequest(reviews.current, 1).catch((failure) => console.error(failure.message));
      // Not every window manager hands the keyboard back, and Escape would reach the agent.
      setTimeout(() => {
        if (reviews?.current && window.isVisible()) window.focus();
      }, 150);
    });
  return message;
}

async function init() {
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Invalid OPENAPPLE_PORT');
  fs.mkdirSync(path.join(directory, 'desktop'), { recursive: true, mode: 0o700 });
  app.setPath('userData', path.join(directory, 'desktop'));
  // Chromium's instance lock is acquired before creating any desktop resources.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', (_event, argv) => {
    if (argv.includes('--tray-only') || argv.includes('--daemon')) return;
    // A second launch while this one is still starting gets its apple once everything is ready.
    if (startupComplete) manualReview().catch(report);
    else appleWanted = true;
  });
  await app.whenReady();
  app.dock?.hide(); // It lives in the menu bar.
  const token = credentials(directory);
  backend = new Backend(pythonBinary(), {
    cwd: root,
    env: { ...process.env, OPENAPPLE_DESKTOP_DIR: root },
  });
  backend.on('fatal', (error) => {
    // Initialization failures already propagate through the awaited health call.
    if (!stopping && startupComplete) {
      report(error).finally(() => app.quit());
    }
  });
  await backend.call('health');
  varieties = await backend.call('varieties');
  choice = await backend.call('choice');
  window = new BrowserWindow({
    ...screen.getPrimaryDisplay().bounds,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    hasShadow: false,
    title: 'OpenApple feeder',
    webPreferences: {
      preload: path.join(root, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (process.platform === 'darwin') {
    window.setAlwaysOnTop(true, 'screen-saver');
    // Otherwise macOS leaves a full-screen terminal to show the apple on the desktop.
    window.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
  }
  const place = () =>
    window.setBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds);
  screen.on('display-removed', place);
  screen.on('display-metrics-changed', place);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.on('close', (event) => {
    if (!stopping) {
      event.preventDefault();
      conceal();
      if (reviews.current)
        reviews
          .decide(reviews.current.id, 'cancelled', '')
          .then(() => reviews.advance())
          .catch(report);
    }
  });
  await window.loadFile(path.join(root, 'overlay.html'));
  // Start the Windows input helper now so the first apple does not wait for it.
  chatDelivery.adapter?.warm?.().catch((error) => console.error(error.message));
  reviews = new Reviews(backend, showRequest, () => {
    window.webContents.send('dismiss');
    conceal();
  });
  feeder = new FeedCoordinator({
    backend,
    reviews,
    delivery: chatDelivery,
    targets: manualTargets,
    release: (typing) => {
      window.setIgnoreMouseEvents(true);
      // Linux hands focus over under the overlay. Windows refuses to, so step aside there and on
      // macOS.
      if (!typing || process.platform === 'linux') return;
      behind = null; // The chat gets the keyboard next.
      conceal(true);
    },
    showRequest,
    onCommitted: () => {
      if (!window.isVisible()) window.showInactive();
      window.webContents.send('fed');
    },
  });
  // Let the renderer display the committed result before advancing the queue.
  const nextApple = (delay) =>
    setTimeout(() => {
      if (stopping) return;
      window.webContents.send('dismiss');
      conceal();
      window.setIgnoreMouseEvents(false);
      makeFocusable();
      reviews.advance().catch(report);
    }, delay);
  ipcMain.handle('switch-agent', async (event, message) => {
    if (!trusted(event)) throw new Error('Untrusted review sender');
    if (
      !message ||
      typeof message !== 'object' ||
      Object.keys(message).some((k) => !['id', 'agent'].includes(k))
    )
      throw new Error('Invalid agent switch');
    if (!reviews.current || reviews.current.id !== message.id || reviews.current.source === 'mcp')
      throw new Error('This review cannot switch target agents');
    const target = manualTargets.get(message.id);
    if (!target || !Array.isArray(target.candidates) || !target.candidates.includes(message.agent))
      throw new Error('Requested agent is not a candidate for this window');
    target.agent = message.agent;
    target.label = `${target.agent} · ${target.title || target.class}`;
    const updated = await backend.call('assign', {
      request_id: message.id,
      agent: target.agent,
      recipient: target.label.slice(0, 1000),
      switching: true,
    });
    reviews.current = updated;
    return updated;
  });
  ipcMain.handle('decision', async (event, message) => {
    if (!trusted(event)) throw new Error('Untrusted review sender');
    if (
      !message ||
      typeof message !== 'object' ||
      Object.keys(message).some((k) => !['id', 'outcome', 'note', 'variety'].includes(k))
    )
      throw new Error('Invalid decision');
    if (!['approved', 'rejected', 'cancelled'].includes(message.outcome))
      throw new Error('Invalid outcome');
    if (
      message.variety !== undefined &&
      message.variety !== reviews.current?.variety &&
      !varieties.some((v) => v.name === message.variety)
    )
      throw new Error('Unknown apple variety');
    let result;
    try {
      result = await feeder.decide(message);
    } catch (error) {
      // The decision may be saved even though a later step failed; keep the queue moving.
      if (reviews.paused) nextApple(1700);
      throw error;
    }
    if (result.deliveryError)
      report(new Error(`Your apple was saved, but not delivered. ${result.deliveryError}`));
    await menu().catch((error) => console.error(error.message));
    nextApple(result.delivery_status === 'failed' ? 5000 : 1700);
    return result;
  });
  ipcMain.on('hide-overlay', (event) => {
    if (trusted(event) && !reviews.current) conceal();
  });
  ipcMain.on('renderer-error', (event, message) => {
    if (!trusted(event)) return;
    // Electron puts words of its own in front of an error that crosses over.
    const reason = String(message).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
    report(new Error(reason.slice(0, 1000)));
  });
  server = await startBridge({
    backend,
    token,
    port,
    requested: (id, pid) => origins.set(id, pid),
    changed: () => reviews.refresh(),
  });
  const icon = nativeImage.createFromPath(
    path.join(root, 'icon', process.platform === 'win32' ? 'icon.ico' : 'Template.png'),
  );
  if (process.platform === 'darwin') icon.setTemplateImage(true);
  if (!icon.isEmpty()) {
    tray = new Tray(icon.resize({ width: 22, height: 22 }));
    tray.on('click', () => {
      manualReview().catch(report);
    });
    if (process.platform === 'darwin')
      tray.on('right-click', () => tray.popUpContextMenu(trayOptions));
    await menu();
  }
  expiryTimer = setInterval(() => reviews.refresh().catch(report), 1000);
  await reviews.refresh();
  startupComplete = true;
  if (appleWanted && !reviews.current) await manualReview();
}
app.on('before-quit', () => {
  stopping = true;
  clearInterval(expiryTimer);
  server?.close();
  backend?.close();
});
app.on('window-all-closed', () => {});
init().catch(async (error) => {
  if (error.code === 'EADDRINUSE')
    error.message = `Port ${port} is already in use by another program. Close it, or set OPENAPPLE_PORT to a free port for both OpenApple and your agents.`;
  await report(error);
  app.quit();
});
