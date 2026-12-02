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
contextBridge.exposeInMainWorld('dicomweb', {
  servers: () => ipcRenderer.invoke('dw-servers'),
  save: (srv) => ipcRenderer.invoke('dw-save', srv),
  remove: (id) => ipcRenderer.invoke('dw-delete', id),
  test: (id) => ipcRenderer.invoke('dw-test', id),
  search: (id, q) => ipcRenderer.invoke('dw-search', id, q),
  retrieve: (id, studyUID, jobId) => ipcRenderer.invoke('dw-retrieve', id, studyUID, jobId),
  store: (id, paths, jobId) => ipcRenderer.invoke('dw-store', id, paths, jobId),
  cancel: (jobId) => ipcRenderer.invoke('dw-cancel', jobId),
  onProgress: (cb) => ipcRenderer.on('dw-progress', (_e, p) => cb(p)),
});
contextBridge.exposeInMainWorld('platform', { setTheme: (m) => ipcRenderer.invoke('set-theme', m) });
