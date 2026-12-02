const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  openDialog: (kind) => ipcRenderer.invoke('open-dialog', kind),
  scanPaths: (paths) => ipcRenderer.invoke('scan-paths', paths),
  readFile: (p) => ipcRenderer.invoke('read-file', p),
  savePng: (dataUrl, name) => ipcRenderer.invoke('save-png', dataUrl, name),
  saveText: (text, name) => ipcRenderer.invoke('save-text', text, name),
  pathForFile: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  importBuffers: (items) => ipcRenderer.invoke('import-buffers', items),
  onScanStatus: (cb) => ipcRenderer.on('scan-status', (_e, t) => cb(t)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd) => cb(cmd)),
  onScanProgress: (cb) => ipcRenderer.on('scan-progress', (_e, p) => cb(p)),
  onStudiesLoaded: (cb) => ipcRenderer.on('studies-loaded', (_e, s) => cb(s)),
});
contextBridge.exposeInMainWorld('platform', { setTheme: (m) => ipcRenderer.invoke('set-theme', m) });
