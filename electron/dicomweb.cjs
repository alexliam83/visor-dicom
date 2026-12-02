// Cliente DICOMweb (QIDO-RS, WADO-RS, STOW-RS) en el proceso principal.
// Las peticiones salen con net.fetch de Electron: usan el proxy y los
// certificados del sistema, y no tienen las restricciones CORS del navegador.
const { app, net, safeStorage, session } = require('electron');
const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');

const CONFIG = () => path.join(app.getPath('userData'), 'dicomweb.json');
const CACHE = () => path.join(app.getPath('userData'), 'cache', 'dicomweb');

// ------------------------------------------------------------ Configuración
const enc = (s) => {
  if (!s) return '';
  if (safeStorage.isEncryptionAvailable()) return 'enc:' + safeStorage.encryptString(s).toString('base64');
  return 'b64:' + Buffer.from(s, 'utf8').toString('base64');
};
const dec = (s) => {
  if (!s) return '';
  if (s.startsWith('enc:')) { try { return safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')); } catch { return ''; } }
  if (s.startsWith('b64:')) return Buffer.from(s.slice(4), 'base64').toString('utf8');
  return s;
};

async function loadServers() {
  try { return JSON.parse(await fs.readFile(CONFIG(), 'utf8')).servers || []; } catch { return []; }
}
async function saveServers(servers) {
  await fs.mkdir(path.dirname(CONFIG()), { recursive: true });
  await fs.writeFile(CONFIG(), JSON.stringify({ servers }, null, 2));
  applyInsecure(servers);
}
// Para la interfaz: nunca se devuelven las contraseñas, solo si hay una guardada.
const publicServer = (s) => ({ ...s, password: '', token: '', hasPassword: !!s.password, hasToken: !!s.token });

async function upsertServer(input) {
  const servers = await loadServers();
  const i = servers.findIndex((s) => s.id === input.id);
  const prev = i >= 0 ? servers[i] : {};
  const s = {
    id: input.id || crypto.randomUUID(),
    name: (input.name || '').trim() || 'Servidor DICOMweb',
    url: (input.url || '').trim().replace(/\/+$/, ''),
    qidoUrl: (input.qidoUrl || '').trim().replace(/\/+$/, ''),
    wadoUrl: (input.wadoUrl || '').trim().replace(/\/+$/, ''),
    stowUrl: (input.stowUrl || '').trim().replace(/\/+$/, ''),
    auth: input.auth || 'none',
    user: input.user || '',
    password: input.password ? enc(input.password) : (input.auth === 'basic' ? prev.password || '' : ''),
    token: input.token ? enc(input.token) : (input.auth === 'bearer' ? prev.token || '' : ''),
    insecure: !!input.insecure,
  };
  if (i >= 0) servers[i] = s; else servers.push(s);
  await saveServers(servers);
  return publicServer(s);
}
async function deleteServer(id) {
  await saveServers((await loadServers()).filter((s) => s.id !== id));
}

// Certificados no válidos (autofirmados) solo en los servidores marcados.
let insecureHosts = new Set();
function applyInsecure(servers) {
  insecureHosts = new Set(servers.filter((s) => s.insecure).flatMap((s) => [s.url, s.qidoUrl, s.wadoUrl, s.stowUrl].filter(Boolean).map((u) => { try { return new URL(u).hostname; } catch { return ''; } })));
}
function initDicomweb() {
  session.defaultSession.setCertificateVerifyProc((req, cb) => cb(insecureHosts.has(req.hostname) ? 0 : -3));
  loadServers().then(applyInsecure);
}

// ------------------------------------------------------------ HTTP
async function getServer(id) {
  const s = (await loadServers()).find((x) => x.id === id);
  if (!s) throw new Error('Servidor no encontrado');
  return s;
}
const root = (s, kind) => s[kind + 'Url'] || s.url;

async function request(s, kind, rel, { method = 'GET', headers = {}, body, accept } = {}) {
  const url = root(s, kind) + rel;
  const h = { ...headers };
  if (accept) h.Accept = accept;
  if (s.auth === 'basic') h.Authorization = 'Basic ' + Buffer.from(`${s.user}:${dec(s.password)}`).toString('base64');
  if (s.auth === 'bearer') h.Authorization = 'Bearer ' + dec(s.token);
  let res;
  // Tiempo máximo hasta recibir cabeceras: 30 s (5 min para envíos grandes).
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), method === 'POST' ? 300000 : 30000);
  try {
    res = await net.fetch(url, { method, headers: h, body, signal: ctrl.signal, bypassCustomProtocolHandlers: true });
  } catch (e) {
    const why = ctrl.signal.aborted ? 'el servidor no responde (tiempo agotado)' : e.message;
    throw new Error(`No se pudo conectar con ${new URL(url).host}: ${why}`);
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 401 || res.status === 403) throw new Error(`El servidor rechaza las credenciales (HTTP ${res.status})`);
  return res;
}

async function json(s, rel) {
  const res = await request(s, 'qido', rel, { accept: 'application/dicom+json, application/json' });
  if (res.status === 204) return [];
  if (!res.ok) throw new Error(`QIDO-RS respondió HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const t = await res.text();
  return t.trim() ? JSON.parse(t) : [];
}

// ------------------------------------------------------------ DICOM JSON
const v = (o, tag) => o?.[tag]?.Value?.[0];
const pn = (o, tag) => {
  const x = v(o, tag);
  if (!x) return '';
  if (typeof x === 'string') return x;
  return (x.Alphabetic || x.Ideographic || x.Phonetic || '').replace(/\^/g, ' ').trim();
};
const all = (o, tag) => o?.[tag]?.Value || [];

function studyRow(o) {
  return {
    studyUID: v(o, '0020000D'),
    patientName: pn(o, '00100010'),
    patientId: v(o, '00100020') || '',
    birthDate: v(o, '00100030') || '',
    sex: v(o, '00100040') || '',
    date: v(o, '00080020') || '',
    time: v(o, '00080030') || '',
    accession: v(o, '00080050') || '',
    description: v(o, '00081030') || '',
    modalities: all(o, '00080061').join('/'),
    referring: pn(o, '00080090'),
    series: v(o, '00201206') ?? '',
    instances: v(o, '00201208') ?? '',
  };
}

// ------------------------------------------------------------ QIDO-RS
async function testServer(id) {
  const s = await getServer(id);
  const t0 = Date.now();
  const r = await json(s, '/studies?limit=1');
  return { ok: true, ms: Date.now() - t0, sample: r.length };
}

async function searchStudies(id, q) {
  const s = await getServer(id);
  const p = new URLSearchParams();
  const wild = (x) => (x && !/[*?]/.test(x) ? `*${x}*` : x);
  if (q.patientName) p.set('PatientName', wild(q.patientName.trim()));
  if (q.patientId) p.set('PatientID', wild(q.patientId.trim()));
  if (q.accession) p.set('AccessionNumber', q.accession.trim());
  if (q.description) p.set('StudyDescription', wild(q.description.trim()));
  if (q.modality) p.set('ModalitiesInStudy', q.modality);
  const d = (x) => (x || '').replace(/-/g, '');
  if (q.dateFrom || q.dateTo) p.set('StudyDate', `${d(q.dateFrom)}-${d(q.dateTo)}`);
  p.set('limit', String(q.limit || 200));
  p.set('fuzzymatching', 'true');
  ['00081030', '00080061', '00201206', '00201208', '00100030', '00100040', '00080090'].forEach((t) => p.append('includefield', t));
  const rows = (await json(s, '/studies?' + p.toString())).map(studyRow).filter((r) => r.studyUID);
  rows.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  return rows;
}

async function listSeries(s, studyUID) {
  const r = await json(s, `/studies/${studyUID}/series?includefield=0008103E&includefield=00200011&includefield=00201209`);
  return r.map((o) => ({ seriesUID: v(o, '0020000E'), modality: v(o, '00080060') || '', number: v(o, '00200011') ?? '', description: v(o, '0008103E') || '', instances: v(o, '00201209') ?? '' }))
    .filter((x) => x.seriesUID);
}

async function listInstances(s, studyUID, seriesUID) {
  const out = [];
  // Algunos servidores paginan: pedimos en bloques hasta que no haya más.
  for (let offset = 0; ; offset += 1000) {
    const r = await json(s, `/studies/${studyUID}/series/${seriesUID}/instances?limit=1000&offset=${offset}`);
    r.forEach((o) => { const sop = v(o, '00080018'); if (sop) out.push({ sop, number: v(o, '00200013') || 0 }); });
    if (r.length < 1000) break;
  }
  return out;
}

// ------------------------------------------------------------ WADO-RS
function boundaryOf(ct) {
  const m = /boundary="?([^";]+)"?/i.exec(ct || '');
  return m ? m[1] : null;
}
// Divide una respuesta multipart/related en sus partes (solo cuerpos).
function splitMultipart(buf, boundary) {
  const parts = [];
  const delim = Buffer.from('--' + boundary);
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    let start = pos + delim.length;
    if (buf[start] === 0x2d && buf[start + 1] === 0x2d) break; // --boundary-- final
    const headEnd = buf.indexOf('\r\n\r\n', start);
    if (headEnd === -1) break;
    start = headEnd + 4;
    const next = buf.indexOf(delim, start);
    if (next === -1) break;
    let end = next;
    if (buf[end - 2] === 0x0d && buf[end - 1] === 0x0a) end -= 2;
    parts.push(buf.subarray(start, end));
    pos = next;
  }
  return parts;
}

const ACCEPTS = [
  'multipart/related; type="application/dicom"; transfer-syntax=*',
  'multipart/related; type="application/dicom"',
];

async function fetchInstance(s, studyUID, seriesUID, sop, state) {
  const rel = `/studies/${studyUID}/series/${seriesUID}/instances/${sop}`;
  for (let i = state.acceptIndex; i < ACCEPTS.length; i++) {
    const res = await request(s, 'wado', rel, { accept: ACCEPTS[i] });
    if ((res.status === 406 || res.status === 400) && i + 1 < ACCEPTS.length) { state.acceptIndex = i + 1; continue; }
    if (!res.ok) throw new Error(`WADO-RS respondió HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const b = boundaryOf(res.headers.get('content-type'));
    if (!b) return buf; // algunos servidores devuelven application/dicom directamente
    const parts = splitMultipart(buf, b);
    if (!parts.length) throw new Error('Respuesta WADO-RS vacía');
    return parts[0];
  }
  throw new Error('El servidor no acepta ningún formato de descarga');
}

async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

const cancelled = new Set();

// Descarga un estudio serie a serie. Cada serie terminada se entrega con
// onSeries(paths) para que el visor la muestre sin esperar al resto.
async function retrieveStudy(id, studyUID, { onProgress, onSeries, jobId }) {
  const s = await getServer(id);
  const series = await listSeries(s, studyUID);
  if (!series.length) throw new Error('El estudio no tiene series');
  const lists = [];
  for (const se of series) lists.push({ se, inst: await listInstances(s, studyUID, se.seriesUID) });
  const total = lists.reduce((n, l) => n + l.inst.length, 0);
  let done = 0;
  let failed = 0;
  const state = { acceptIndex: 0 };
  // Series con imágenes primero; dentro, por número de serie
  lists.sort((a, b) => (Number(a.se.number) || 0) - (Number(b.se.number) || 0));
  for (const { se, inst } of lists) {
    const dir = path.join(CACHE(), studyUID, se.seriesUID);
    await fs.mkdir(dir, { recursive: true });
    const paths = [];
    await pool(inst, 6, async ({ sop }) => {
      if (cancelled.has(jobId)) return;
      const file = path.join(dir, sop + '.dcm');
      try {
        await fs.access(file); // ya en caché
      } catch {
        try {
          const bytes = await fetchInstance(s, studyUID, se.seriesUID, sop, state);
          await fs.writeFile(file, bytes);
        } catch (e) {
          failed++;
          if (failed === 1) onProgress({ done, total, failed, error: e.message });
          return;
        }
      }
      paths.push(file);
      done++;
      if (done % 5 === 0 || done === total) onProgress({ done, total, failed });
    });
    if (cancelled.has(jobId)) break;
    if (paths.length) await onSeries(paths);
  }
  const wasCancelled = cancelled.delete(jobId);
  onProgress({ done, total, failed, finished: true, cancelled: wasCancelled });
  return { done, total, failed, cancelled: wasCancelled };
}

// ------------------------------------------------------------ STOW-RS
async function storeFiles(id, files, onProgress) {
  const s = await getServer(id);
  let sent = 0;
  let failed = 0;
  const errors = [];
  for (let i = 0; i < files.length; i += 20) {
    const batch = files.slice(i, i + 20);
    const boundary = 'visor-' + crypto.randomBytes(12).toString('hex');
    const chunks = [];
    for (const f of batch) {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`));
      chunks.push(await fs.readFile(f));
      chunks.push(Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    const res = await request(s, 'stow', '/studies', {
      method: 'POST',
      accept: 'application/dicom+json',
      headers: { 'Content-Type': `multipart/related; type="application/dicom"; boundary=${boundary}` },
      body: Buffer.concat(chunks),
    });
    const text = await res.text();
    let failedHere = 0;
    try {
      const j = JSON.parse(text);
      failedHere = (j['00081198']?.Value || []).length;
    } catch { /* respuesta sin JSON */ }
    if (!res.ok && res.status !== 202) { failedHere = batch.length; errors.push(`HTTP ${res.status}: ${text.slice(0, 160)}`); }
    failed += failedHere;
    sent += batch.length - failedHere;
    onProgress({ sent, failed, total: files.length });
  }
  return { sent, failed, total: files.length, errors };
}

module.exports = {
  initDicomweb, loadServers: async () => (await loadServers()).map(publicServer), upsertServer, deleteServer,
  testServer, searchStudies, retrieveStudy, storeFiles, listSeriesFor: async (id, st) => listSeries(await getServer(id), st),
  cancel: (jobId) => cancelled.add(jobId), splitMultipart,
};
