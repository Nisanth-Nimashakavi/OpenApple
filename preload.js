const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bridge', {
  feedApple: (id, variety) => ipcRenderer.invoke('decision', { id, outcome: 'approved', variety }),
  dropApple: (id) => ipcRenderer.invoke('decision', { id, outcome: 'cancelled' }),
  switchAgent: (id, agent) => ipcRenderer.invoke('switch-agent', { id, agent }),
  hideOverlay: () => ipcRenderer.send('hide-overlay'),
  reportError: (message) => ipcRenderer.send('renderer-error', String(message)),
  onSpawnApple: (fn) => ipcRenderer.on('review', (_, data) => fn(data)),
  onVariety: (fn) => ipcRenderer.on('variety', (_, name) => fn(name)),
  onFed: (fn) => ipcRenderer.on('fed', () => fn()),
  onDropApple: (fn) => ipcRenderer.on('drop-apple', () => fn()),
  onDismiss: (fn) => ipcRenderer.on('dismiss', () => fn()),
});
