// Plataforma de escritorio: habla con el proceso principal de Electron
// (ver electron/preload.cjs). Los archivos se identifican por su ruta.
export function createElectronPlatform() {
  const api = window.api;
  const dw = window.dicomweb;
  const handlers = { menu: [], 'scan-progress': [], 'studies-loaded': [], 'scan-status': [] };
  api.onMenu((c) => handlers.menu.forEach((h) => h(c)));
  api.onScanProgress((p) => handlers['scan-progress'].forEach((h) => h(p)));
  api.onStudiesLoaded((s) => handlers['studies-loaded'].forEach((h) => h(s)));
  api.onScanStatus((t) => handlers['scan-status'].forEach((h) => h(t)));

  return {
    kind: 'electron',
    canOpenFolders: true,
    capabilities: { dimse: true },
    on(event, cb) { handlers[event].push(cb); },
    openFiles: (kind) => api.openDialog(kind),
    scanPaths: (paths) => api.scanPaths(paths),
    readFile: (ref) => api.readFile(ref),
    savePng: (dataUrl, name) => api.savePng(dataUrl, name).then(Boolean),
    saveText: (text, name) => api.saveText(text, name).then(Boolean),
    setTheme: (mode) => window.platform?.setTheme(mode),

    // Lee lo soltado en la ventana. Hay que leer dataTransfer antes de
    // cualquier await, porque el navegador lo vacía al terminar el evento.
    scanDrop(dt) {
      const files = [...(dt.files || [])];
      const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
      const fromUri = (u) => { try { return decodeURIComponent(new URL(u).pathname); } catch { return null; } };
      // Lista de URIs file:// (gestores de archivos de Linux/Wayland)
      if (!paths.length) {
        (dt.getData('text/uri-list') || '').split(/\r?\n/).map((l) => l.trim())
          .filter((l) => l.startsWith('file://')).map(fromUri).filter(Boolean).forEach((p) => paths.push(p));
      }
      if (!paths.length) {
        (dt.getData('text/plain') || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((l) => {
          if (l.startsWith('file://')) { const p = fromUri(l); if (p) paths.push(p); } else if (l.startsWith('/') || /^[a-zA-Z]:\\/.test(l)) paths.push(l);
        });
      }
      if (paths.length) return api.scanPaths(paths);
      // Sin ruta: se envía el contenido (no sirve para carpetas)
      if (files.length) {
        return Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })))
          .then((items) => api.importBuffers(items));
      }
      return null;
    },

    dicomweb: {
      servers: () => dw.servers(),
      save: (srv) => dw.save(srv),
      remove: (id) => dw.remove(id),
      test: (id) => dw.test(id),
      search: (id, q) => dw.search(id, q),
      retrieve: (id, uid, jobId) => dw.retrieve(id, uid, jobId),
      store: (id, refs, jobId) => dw.store(id, refs, jobId),
      cancel: (jobId) => dw.cancel(jobId),
      onProgress: (cb) => dw.onProgress(cb),
    },
  };
}
