// Proceso principal de Electron: ventanas, diálogos y acceso a disco.
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, protocol, net, nativeTheme } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

// En producción servimos la interfaz por app:// (no file://) para que los
// web workers en módulo y el WebAssembly de los códecs funcionen.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
const DIST = path.join(__dirname, '..', 'dist');

// En Linux con Wayland, arrastrar archivos desde otras aplicaciones a Electron
// falla a menudo. Usamos X11 (XWayland), salvo que se pida otra cosa con
// --ozone-platform=... o VISOR_WAYLAND=1.
if (process.platform === 'linux' && !process.env.VISOR_WAYLAND && !process.argv.some((a) => a.startsWith('--ozone-platform'))) {
  app.commandLine.appendSwitch('ozone-platform', 'x11');
}
const fs = require('fs/promises');
const fsSync = require('fs');
const os = require('os');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const dicomParser = require('dicom-parser');
const yauzl = require('yauzl');
const dw = require('./dicomweb.cjs');

// Carpeta temporal de esta sesión: ZIP descomprimidos y archivos arrastrados
// sin ruta. Se borra al cerrar la app.
const TMP = path.join(os.tmpdir(), `visor-dicom-${process.pid}`);

const isDev = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 950,
    backgroundColor: '#0b0e13',
    title: 'Visor DICOM',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (isDev) win.loadURL(process.env.VITE_DEV_SERVER_URL);
  else win.loadURL('app://visor/index.html');
  buildMenu();
}

function buildMenu() {
  const send = (cmd) => () => win.webContents.send('menu', cmd);
  const template = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    {
      label: 'Archivo',
      submenu: [
        { label: 'Abrir archivos…', accelerator: 'CmdOrCtrl+O', click: send('open-files') },
        { label: 'Abrir carpeta / CD…', accelerator: 'CmdOrCtrl+Shift+O', click: send('open-folder') },
        { label: 'PACS / DICOMweb…', accelerator: 'CmdOrCtrl+P', click: send('pacs') },
        { type: 'separator' },
        { label: 'Exportar captura…', accelerator: 'CmdOrCtrl+S', click: send('snapshot') },
        { type: 'separator' },
        process.platform === 'darwin' ? { role: 'close' } : { role: 'quit', label: 'Salir' },
      ],
    },
    {
      label: 'Ver',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'togglefullscreen', label: 'Pantalla completa' },
        { type: 'separator' },
        { label: 'Etiquetas DICOM', accelerator: 'CmdOrCtrl+T', click: send('tags') },
      ],
    },
    { label: 'Ayuda', submenu: [{ label: 'Atajos de teclado', click: send('shortcuts') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- ZIP ----------
const status = (text) => win?.webContents.send('scan-status', text);

async function isZip(p) {
  if (/\.zip$/i.test(p)) return true;
  // También ZIP sin extensión (p. ej. descargas renombradas): firma PK\x03\x04
  try {
    const fh = await fs.open(p, 'r');
    const b = Buffer.alloc(4);
    await fh.read(b, 0, 4, 0);
    await fh.close();
    return b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  } catch { return false; }
}

async function extractZip(file) {
  const dest = path.join(TMP, 'zip-' + crypto.randomBytes(6).toString('hex'));
  await fs.mkdir(dest, { recursive: true });
  status(`Descomprimiendo ${path.basename(file)}…`);
  const zip = await yauzl.openPromise(file);
  let n = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      if (name.endsWith('/') || name.startsWith('__MACOSX/') || path.basename(name).startsWith('._')) continue;
      const out = path.resolve(dest, name);
      if (!out.startsWith(dest + path.sep)) continue; // evita rutas fuera de la carpeta (zip slip)
      await fs.mkdir(path.dirname(out), { recursive: true });
      await pipeline(await zip.openReadStreamPromise(entry), fsSync.createWriteStream(out));
      if (++n % 50 === 0) status(`Descomprimiendo ${path.basename(file)}… ${n} archivos`);
    }
  } finally {
    zip.close();
  }
  return dest;
}

// ---------- Escaneo de archivos DICOM ----------
async function walk(p, out, depth = 0) {
  let st;
  try { st = await fs.stat(p); } catch { return; }
  if (st.isDirectory()) {
    const entries = await fs.readdir(p);
    for (const e of entries) await walk(path.join(p, e), out, depth);
  } else if (st.isFile()) {
    if (depth < 4 && await isZip(p)) {
      try {
        await walk(await extractZip(p), out, depth + 1);
      } catch (e) {
        status(`No se pudo abrir ${path.basename(p)}: ${e.message}`);
      }
    } else out.push(p);
  }
}

const str = (ds, tag) => { try { return (ds.string(tag) || '').trim(); } catch { return ''; } };

async function parseHeader(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 16) return null;
    // Leemos sólo la cabecera (hasta 512 KB) para ir rápido; si no basta, el archivo entero.
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, len);
    const hasDicm = bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d;
    // Sin preámbulo "DICM": DICOM crudo / ACR-NEMA en implícita little endian
    const opts = hasDicm ? { untilTag: 'x7fe00010' } : { untilTag: 'x7fe00010', TransferSyntaxUID: '1.2.840.10008.1.2' };
    if (!hasDicm) {
      const g = bytes[0] | (bytes[1] << 8);
      if (g === 0 || g > 0x7fe0 || g % 2) return null;
    }
    let ds;
    try {
      ds = dicomParser.parseDicom(bytes, opts);
    } catch (e) {
      if (len === size) return null;
      const full = new Uint8Array(await fs.readFile(file));
      ds = dicomParser.parseDicom(full, opts);
    }
    if (ds.elements.x00041200 || ds.elements.x00041220) return null; // DICOMDIR
    if (!ds.elements.x00280010 && !ds.elements.x00080018) return null; // sin imagen ni SOP
    // Archivos sin UIDs (exportaciones viejas, pruebas): se generan a partir de la ruta.
    const h = (t) => '2.25.' + BigInt('0x' + crypto.createHash('sha1').update(t).digest('hex').slice(0, 30)).toString();
    const sop = str(ds, 'x00080018') || h('sop:' + file);
    const study = str(ds, 'x0020000d') || h('study:' + path.dirname(file));
    const series = str(ds, 'x0020000e') || h('series:' + path.dirname(file) + ':' + str(ds, 'x00200011') + ':' + str(ds, 'x00080060'));
    return {
      path: file,
      sopInstanceUID: sop,
      studyInstanceUID: study,
      seriesInstanceUID: series,
      sopClassUID: str(ds, 'x00080016'),
      patientName: str(ds, 'x00100010').replace(/\^/g, ' '),
      patientId: str(ds, 'x00100020'),
      patientBirthDate: str(ds, 'x00100030'),
      patientSex: str(ds, 'x00100040'),
      studyDate: str(ds, 'x00080020'),
      studyTime: str(ds, 'x00080030'),
      studyDescription: str(ds, 'x00081030'),
      accessionNumber: str(ds, 'x00080050'),
      institution: str(ds, 'x00080080'),
      modality: str(ds, 'x00080060'),
      seriesNumber: parseInt(str(ds, 'x00200011')) || 0,
      seriesDescription: str(ds, 'x0008103e'),
      instanceNumber: parseInt(str(ds, 'x00200013')) || 0,
      numberOfFrames: parseInt(str(ds, 'x00280008')) || 1,
      sliceLocation: parseFloat(str(ds, 'x00201041')),
    };
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

async function scan(paths) {
  const files = [];
  for (const p of paths) await walk(p, files);
  const results = [];
  let done = 0;
  const CONC = 16;
  for (let i = 0; i < files.length; i += CONC) {
    const batch = await Promise.all(files.slice(i, i + CONC).map(parseHeader));
    for (const r of batch) if (r) results.push(r);
    done += Math.min(CONC, files.length - i);
    win?.webContents.send('scan-progress', { done, total: files.length });
  }
  return results;
}

ipcMain.handle('open-dialog', async (_e, kind) => {
  const props = kind === 'folder' ? ['openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'];
  const r = await dialog.showOpenDialog(win, {
    properties: props,
    title: 'Abrir estudios DICOM',
    filters: kind === 'folder' ? undefined : [
      { name: 'DICOM y ZIP', extensions: ['dcm', 'dicom', 'dic', 'ima', 'zip', '*'] },
      { name: 'Todos los archivos', extensions: ['*'] },
    ],
  });
  if (r.canceled) return [];
  return scan(r.filePaths);
});
ipcMain.handle('scan-paths', (_e, paths) => scan(paths));
// Archivos arrastrados de los que el sistema no da ruta (p. ej. algunos
// gestores en Wayland): llegan sus bytes, se guardan en temporal y se escanean.
ipcMain.handle('import-buffers', async (_e, items) => {
  const dir = path.join(TMP, 'drop-' + crypto.randomBytes(6).toString('hex'));
  await fs.mkdir(dir, { recursive: true });
  const paths = [];
  for (const [i, it] of items.entries()) {
    const safe = path.basename(it.name || `archivo${i}`).replace(/[^\w.\-]+/g, '_') || `archivo${i}`;
    const p = path.join(dir, `${i}_${safe}`);
    await fs.writeFile(p, Buffer.from(it.data));
    paths.push(p);
  }
  return scan(paths);
});
ipcMain.handle('read-file', async (_e, p) => {
  const b = await fs.readFile(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});
ipcMain.handle('save-png', async (_e, dataUrl, name) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: name || 'captura.png',
    filters: [{ name: 'PNG', extensions: ['png'] }, { name: 'JPEG', extensions: ['jpg'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const b64 = dataUrl.split(',')[1];
  await fs.writeFile(r.filePath, Buffer.from(b64, 'base64'));
  return r.filePath;
});
ipcMain.handle('save-text', async (_e, text, name) => {
  const ext = (name || '').split('.').pop();
  const r = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.writeFile(r.filePath, text, 'utf8');
  return r.filePath;
});
ipcMain.handle('show-in-folder', (_e, p) => shell.showItemInFolder(p));

// ---------- DICOMweb ----------
const ipcSafe = (fn) => async (...a) => {
  try { return { ok: true, data: await fn(...a) }; } catch (e) { return { ok: false, error: e.message || String(e) }; }
};
ipcMain.handle('dw-servers', ipcSafe(() => dw.loadServers()));
ipcMain.handle('dw-save', ipcSafe((_e, srv) => dw.upsertServer(srv)));
ipcMain.handle('dw-delete', ipcSafe((_e, id) => dw.deleteServer(id)));
ipcMain.handle('dw-test', ipcSafe((_e, id) => dw.testServer(id)));
ipcMain.handle('dw-search', ipcSafe((_e, id, q) => dw.searchStudies(id, q)));
ipcMain.handle('dw-cancel', (_e, jobId) => dw.cancel(jobId));
ipcMain.handle('dw-retrieve', ipcSafe((_e, id, studyUID, jobId) => dw.retrieveStudy(id, studyUID, {
  jobId,
  onProgress: (p) => win?.webContents.send('dw-progress', { jobId, studyUID, ...p }),
  onSeries: async (paths) => win?.webContents.send('studies-loaded', await scan(paths)),
})));
ipcMain.handle('dw-store', ipcSafe((_e, id, paths, jobId) => dw.storeFiles(id, paths, (p) => win?.webContents.send('dw-progress', { jobId, ...p }))));

ipcMain.handle('set-theme', (_e, mode) => { nativeTheme.themeSource = mode; });

app.whenReady().then(async () => {
  dw.initDicomweb();
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST)) return new Response('Prohibido', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  // Abrir rutas pasadas por línea de comandos (p.ej. "Abrir con…" o autorun de CD).
  const appPath = path.resolve(app.getAppPath());
  const args = process.argv.slice(1)
    .filter((a) => !a.startsWith('-') && path.resolve(a) !== appPath && path.resolve(a) !== path.resolve(process.execPath))
    .filter((a) => require('fs').existsSync(a));
  if (args.length) win.webContents.once('did-finish-load', async () => {
    win.webContents.send('studies-loaded', await scan(args));
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => { try { fsSync.rmSync(TMP, { recursive: true, force: true }); } catch { /* */ } });
