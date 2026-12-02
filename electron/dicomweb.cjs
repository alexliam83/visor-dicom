// Adaptador de Electron para el cliente DICOMweb común (src/core/dicomweb.mjs):
// red con net.fetch (proxy y certificados del sistema, sin CORS), servidores en
// userData/dicomweb.json con contraseñas cifradas por safeStorage, y caché de
// instancias en disco.
const { app, net, safeStorage, session } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const { pathToFileURL } = require('url');
const { createDimse, closeAll } = require('./dimse.cjs');

const CONFIG = () => path.join(app.getPath('userData'), 'dicomweb.json');
const CACHE = () => path.join(app.getPath('userData'), 'cache', 'dicomweb');

let insecureHosts = new Set();
function applyInsecure(servers) {
  insecureHosts = new Set(servers.filter((s) => s.insecure)
    .flatMap((s) => [s.url, s.qidoUrl, s.wadoUrl, s.stowUrl].filter(Boolean))
    .map((u) => { try { return new URL(u).hostname; } catch { return ''; } }));
}

const storage = {
  async load() {
    try { return JSON.parse(await fs.readFile(CONFIG(), 'utf8')).servers || []; } catch { return []; }
  },
  async save(servers) {
    await fs.mkdir(path.dirname(CONFIG()), { recursive: true });
    await fs.writeFile(CONFIG(), JSON.stringify({ servers }, null, 2));
  },
  async encrypt(s) {
    if (!s) return '';
    if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(s).toString('base64');
    return 'b64:' + Buffer.from(s, 'utf8').toString('base64');
  },
  async decrypt(s) {
    if (!s) return '';
    if (s.startsWith('enc:')) { try { return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')); } catch { return ''; } }
    if (s.startsWith('b64:')) return Buffer.from(s.slice(4), 'base64').toString('utf8');
    return s;
  },
};

const fileFor = (st, se, sop) => path.join(CACHE(), st, se, sop + '.dcm');
const cache = {
  async get(st, se, sop) {
    const f = fileFor(st, se, sop);
    try { await fs.access(f); return f; } catch { return null; }
  },
  async put(st, se, sop, bytes) {
    const f = fileFor(st, se, sop);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, bytes);
    return f;
  },
};

let client;
async function getClient() {
  if (client) return client;
  const core = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'core', 'dicomweb.mjs')).href);
  client = core.createDicomwebClient({
    fetch: (url, init) => net.fetch(url, { ...init, bypassCustomProtocolHandlers: true }),
    storage,
    cache,
    readFile: (p) => fs.readFile(p),
    onServersChanged: applyInsecure,
    dimse: createDimse({ cacheDir: path.join(app.getPath('userData'), 'cache', 'dimse') }),
  });
  return client;
}

function initDicomweb() {
  // Certificados no válidos (autofirmados) solo en los servidores marcados.
  session.defaultSession.setCertificateVerifyProc((req, cb) => cb(insecureHosts.has(req.hostname) ? 0 : -3));
  storage.load().then(applyInsecure);
}

module.exports = { initDicomweb, getClient, closeDimse: closeAll };
