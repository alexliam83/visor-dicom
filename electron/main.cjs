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
const fs = require('fs/promises');
const dicomParser = require('dicom-parser');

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

// ---------- Escaneo de archivos DICOM ----------
async function walk(p, out) {
  let st;
  try { st = await fs.stat(p); } catch { return; }
  if (st.isDirectory()) {
    const entries = await fs.readdir(p);
    for (const e of entries) await walk(path.join(p, e), out);
  } else if (st.isFile()) out.push(p);
}

const str = (ds, tag) => { try { return (ds.string(tag) || '').trim(); } catch { return ''; } };

async function parseHeader(file) {
  const fh = await fs.open(file, 'r');
  try {
    const { size } = await fh.stat();
    if (size < 132) return null;
    // Leemos sólo la cabecera (hasta 512 KB) para ir rápido; si no basta, el archivo entero.
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, len);
    let ds;
    try {
      ds = dicomParser.parseDicom(bytes, { untilTag: 'x7fe00010' });
    } catch (e) {
      if (len === size) return null;
      const full = new Uint8Array(await fs.readFile(file));
      ds = dicomParser.parseDicom(full, { untilTag: 'x7fe00010' });
    }
    const sop = str(ds, 'x00080018');
    const study = str(ds, 'x0020000d');
    const series = str(ds, 'x0020000e');
    if (!sop || !study || !series) return null; // p.ej. DICOMDIR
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
  const r = await dialog.showOpenDialog(win, { properties: props, title: 'Abrir estudios DICOM' });
  if (r.canceled) return [];
  return scan(r.filePaths);
});
ipcMain.handle('scan-paths', (_e, paths) => scan(paths));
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

ipcMain.handle('set-theme', (_e, mode) => { nativeTheme.themeSource = mode; });

app.whenReady().then(async () => {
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
