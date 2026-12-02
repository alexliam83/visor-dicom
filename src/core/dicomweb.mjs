// Cliente DICOMweb (QIDO-RS, WADO-RS, STOW-RS) independiente de la plataforma.
// Cada plataforma aporta:
//   fetch(url, init)           → Response estándar
//   storage.load()/save(list)  → lista de servidores
//   storage.encrypt/decrypt    → protección de contraseñas y tokens
//   cache.get(st, se, sop)     → referencia si ya está descargada, o null
//   cache.put(st, se, sop, u8) → guarda la instancia y devuelve su referencia
//   readFile(ref)              → bytes de un archivo local (para STOW-RS)

const enc = new TextEncoder();
const b64 = (s) => {
  const bytes = enc.encode(s);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
};
const randomId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const trimUrl = (u) => (u || '').trim().replace(/\/+$/, '');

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

// ------------------------------------------------------------ multipart
function indexOf(buf, pat, from = 0) {
  const first = pat[0];
  const end = buf.length - pat.length;
  for (let i = from; i <= end; i++) {
    if (buf[i] !== first) continue;
    let ok = true;
    for (let k = 1; k < pat.length; k++) if (buf[i + k] !== pat[k]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}
export function boundaryOf(ct) {
  const m = /boundary="?([^";]+)"?/i.exec(ct || '');
  return m ? m[1] : null;
}
// Divide una respuesta multipart/related en sus partes (solo los cuerpos).
export function splitMultipart(buf, boundary) {
  const parts = [];
  const delim = enc.encode('--' + boundary);
  const crlf2 = enc.encode('\r\n\r\n');
  let pos = indexOf(buf, delim);
  while (pos !== -1) {
    let start = pos + delim.length;
    if (buf[start] === 0x2d && buf[start + 1] === 0x2d) break; // --boundary-- final
    const headEnd = indexOf(buf, crlf2, start);
    if (headEnd === -1) break;
    start = headEnd + 4;
    const next = indexOf(buf, delim, start);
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

async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; await fn(items[k], k); }
  });
  await Promise.all(workers);
}

// dimse (opcional): implementación de DICOM clásico { test, search, retrieve, store, cancel }
// para servidores con type === 'dimse'. Solo existe en escritorio (necesita sockets TCP).
export function createDicomwebClient({ fetch, storage, cache, readFile, onServersChanged, dimse }) {
  const cancelled = new Set();
  const publicServer = (s) => ({ ...s, password: '', token: '', hasPassword: !!s.password, hasToken: !!s.token });

  async function loadServers() { return (await storage.load()) || []; }
  async function saveServers(list) { await storage.save(list); onServersChanged?.(list); }
  async function getServer(id) {
    const s = (await loadServers()).find((x) => x.id === id);
    if (!s) throw new Error('Servidor no encontrado');
    return s;
  }
  const root = (s, kind) => s[kind + 'Url'] || s.url;
  const isDimse = (s) => s.type === 'dimse';
  const needDimse = () => {
    if (!dimse) throw new Error('Los servidores DICOM clásicos (DIMSE) solo funcionan en la app de escritorio; aquí usa DICOMweb');
    return dimse;
  };

  async function request(s, kind, rel, { method = 'GET', headers = {}, body, accept } = {}) {
    const url = root(s, kind) + rel;
    const h = { ...headers };
    if (accept) h.Accept = accept;
    if (s.auth === 'basic') h.Authorization = 'Basic ' + b64(`${s.user}:${await storage.decrypt(s.password)}`);
    if (s.auth === 'bearer') h.Authorization = 'Bearer ' + (await storage.decrypt(s.token));
    // Tiempo máximo hasta recibir cabeceras: 30 s (5 min para envíos).
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), method === 'POST' ? 300000 : 30000);
    let res;
    try {
      res = await fetch(url, { method, headers: h, body, signal: ctrl.signal });
    } catch (e) {
      const host = (() => { try { return new URL(url).host; } catch { return url; } })();
      const why = ctrl.signal.aborted ? 'el servidor no responde (tiempo agotado)' : (e.message || String(e));
      throw new Error(`No se pudo conectar con ${host}: ${why}`);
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

  async function listSeries(s, studyUID) {
    const r = await json(s, `/studies/${studyUID}/series?includefield=0008103E&includefield=00200011&includefield=00201209`);
    return r.map((o) => ({ seriesUID: v(o, '0020000E'), modality: v(o, '00080060') || '', number: v(o, '00200011') ?? '', description: v(o, '0008103E') || '', instances: v(o, '00201209') ?? '' }))
      .filter((x) => x.seriesUID);
  }

  async function listInstances(s, studyUID, seriesUID) {
    const out = [];
    for (let offset = 0; ; offset += 1000) { // algunos servidores paginan
      const r = await json(s, `/studies/${studyUID}/series/${seriesUID}/instances?limit=1000&offset=${offset}`);
      r.forEach((o) => { const sop = v(o, '00080018'); if (sop) out.push({ sop, number: v(o, '00200013') || 0 }); });
      if (r.length < 1000) break;
    }
    return out;
  }

  async function fetchInstance(s, studyUID, seriesUID, sop, state) {
    const rel = `/studies/${studyUID}/series/${seriesUID}/instances/${sop}`;
    for (let i = state.acceptIndex; i < ACCEPTS.length; i++) {
      const res = await request(s, 'wado', rel, { accept: ACCEPTS[i] });
      if ((res.status === 406 || res.status === 400) && i + 1 < ACCEPTS.length) { state.acceptIndex = i + 1; continue; }
      if (!res.ok) throw new Error(`WADO-RS respondió HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const b = boundaryOf(res.headers.get('content-type'));
      if (!b) return buf; // algunos servidores devuelven application/dicom directamente
      const parts = splitMultipart(buf, b);
      if (!parts.length) throw new Error('Respuesta WADO-RS vacía');
      return parts[0];
    }
    throw new Error('El servidor no acepta ningún formato de descarga');
  }

  return {
    async servers() { return (await loadServers()).map(publicServer); },

    async save(input) {
      const servers = await loadServers();
      const i = servers.findIndex((s) => s.id === input.id);
      const prev = i >= 0 ? servers[i] : {};
      const s = {
        id: input.id || randomId(),
        name: (input.name || '').trim() || 'Servidor DICOMweb',
        url: trimUrl(input.url),
        qidoUrl: trimUrl(input.qidoUrl),
        wadoUrl: trimUrl(input.wadoUrl),
        stowUrl: trimUrl(input.stowUrl),
        type: input.type === 'dimse' ? 'dimse' : 'dicomweb',
        // DIMSE: AE Title remoto, host y puerto; AE Title local; método y puerto de recepción
        aet: (input.aet || '').trim(),
        host: (input.host || '').trim(),
        port: Number(input.port) || 104,
        callingAet: (input.callingAet || '').trim() || 'VISORDICOM',
        method: input.method === 'C-GET' ? 'C-GET' : 'C-MOVE',
        localPort: Number(input.localPort) || 11112,
        auth: input.auth || 'none',
        user: input.user || '',
        password: input.password ? await storage.encrypt(input.password) : (input.auth === 'basic' ? prev.password || '' : ''),
        token: input.token ? await storage.encrypt(input.token) : (input.auth === 'bearer' ? prev.token || '' : ''),
        insecure: !!input.insecure,
      };
      if (i >= 0) servers[i] = s; else servers.push(s);
      await saveServers(servers);
      return publicServer(s);
    },

    async remove(id) { await saveServers((await loadServers()).filter((s) => s.id !== id)); },

    async test(id) {
      const s = await getServer(id);
      if (isDimse(s)) return needDimse().test(s);
      const t0 = Date.now();
      const r = await json(s, '/studies?limit=1');
      return { ok: true, ms: Date.now() - t0, sample: r.length };
    },

    async search(id, q) {
      const s = await getServer(id);
      if (isDimse(s)) return needDimse().search(s, q);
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
    },

    // Descarga un estudio serie a serie; cada serie terminada se entrega con
    // onSeries(refs) para que el visor la muestre sin esperar al resto.
    async retrieve(id, studyUID, { jobId, onProgress, onSeries }) {
      const s = await getServer(id);
      if (isDimse(s)) return needDimse().retrieve(s, studyUID, { jobId, onProgress, onSeries });
      const series = await listSeries(s, studyUID);
      if (!series.length) throw new Error('El estudio no tiene series');
      const lists = [];
      for (const se of series) lists.push({ se, inst: await listInstances(s, studyUID, se.seriesUID) });
      const total = lists.reduce((n, l) => n + l.inst.length, 0);
      let done = 0;
      let failed = 0;
      const state = { acceptIndex: 0 };
      lists.sort((a, b) => (Number(a.se.number) || 0) - (Number(b.se.number) || 0));
      for (const { se, inst } of lists) {
        const refs = [];
        await pool(inst, 6, async ({ sop }) => {
          if (cancelled.has(jobId)) return;
          let ref = await cache.get(studyUID, se.seriesUID, sop);
          if (!ref) {
            try {
              ref = await cache.put(studyUID, se.seriesUID, sop, await fetchInstance(s, studyUID, se.seriesUID, sop, state));
            } catch (e) {
              failed++;
              if (failed === 1) onProgress({ done, total, failed, error: e.message });
              return;
            }
          }
          refs.push(ref);
          done++;
          if (done % 5 === 0 || done === total) onProgress({ done, total, failed });
        });
        if (cancelled.has(jobId)) break;
        if (refs.length) await onSeries(refs);
      }
      const wasCancelled = cancelled.delete(jobId);
      onProgress({ done, total, failed, finished: true, cancelled: wasCancelled });
      return { done, total, failed, cancelled: wasCancelled };
    },

    async store(id, refs, onProgress) {
      const s = await getServer(id);
      if (isDimse(s)) return needDimse().store(s, refs, onProgress);
      let sent = 0;
      let failed = 0;
      const errors = [];
      for (let i = 0; i < refs.length; i += 20) {
        const batch = refs.slice(i, i + 20);
        const boundary = 'visor-' + randomId().replace(/-/g, '');
        const chunks = [];
        for (const ref of batch) {
          chunks.push(enc.encode(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`));
          chunks.push(new Uint8Array(await readFile(ref)));
          chunks.push(enc.encode('\r\n'));
        }
        chunks.push(enc.encode(`--${boundary}--\r\n`));
        const body = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
        let o = 0;
        chunks.forEach((c) => { body.set(c, o); o += c.length; });
        const res = await request(s, 'stow', '/studies', {
          method: 'POST',
          accept: 'application/dicom+json',
          headers: { 'Content-Type': `multipart/related; type="application/dicom"; boundary=${boundary}` },
          body,
        });
        const text = await res.text();
        let failedHere = 0;
        try { failedHere = (JSON.parse(text)['00081198']?.Value || []).length; } catch { /* sin JSON */ }
        if (!res.ok && res.status !== 202) { failedHere = batch.length; errors.push(`HTTP ${res.status}: ${text.slice(0, 160)}`); }
        failed += failedHere;
        sent += batch.length - failedHere;
        onProgress({ sent, failed, total: refs.length });
      }
      return { sent, failed, total: refs.length, errors };
    },

    cancel(jobId) { cancelled.add(jobId); dimse?.cancel(jobId); },
  };
}
