// Cliente DICOM clásico (DIMSE) para el proceso principal de Electron:
// C-ECHO (verificar), C-FIND (buscar), C-MOVE / C-GET (descargar) y C-STORE (enviar).
// Para C-MOVE se arranca un servidor de recepción (Storage SCP) local.
const path = require('path');
const fs = require('fs/promises');
const dimse = require('dcmjs-dimse');

// Sin registro de depuración (muy verboso), también el de la copia de dcmjs que usa dcmjs-dimse
dimse.log.setLevel('silent');
for (const id of ['dcmjs-dimse/node_modules/dcmjs', 'dcmjs']) {
  try { require(id).log?.setLevel?.('silent'); } catch { /* no instalada */ }
}

// Conversión entre sintaxis comprimidas para C-STORE (se inicia una vez)
let transcodingReady = null;
const initTranscoding = () => (transcodingReady ||= dimse.Transcoding.initializeAsync().catch(() => {}));

const { Client, Server, Scp } = dimse;
const { CEchoRequest, CFindRequest, CMoveRequest, CGetRequest, CStoreRequest } = dimse.requests;
const { CStoreResponse, CEchoResponse } = dimse.responses;
const { Status, PresentationContextResult, SopClass, StorageClass, RejectResult, RejectSource, RejectReason } = dimse.constants;

const STORAGE = new Set(Object.values(StorageClass));
const isPending = (s) => s === Status.Pending || s === 0xff01;
const hex = (s) => '0x' + Number(s).toString(16).padStart(4, '0');

// ------------------------------------------------------------ utilidades
function first(v) {
  if (Array.isArray(v)) return v.length ? first(v[0]) : '';
  if (v && typeof v === 'object') return v.Alphabetic || v.Ideographic || v.Phonetic || '';
  return v ?? '';
}
const pn = (v) => String(first(v)).replace(/\^/g, ' ').trim();

function opts() {
  return { connectTimeout: 10000, associationTimeout: 30000, pduTimeout: 120000 };
}

// Ejecuta peticiones en una asociación y espera a que se cierre.
function run(s, requests, setup) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let failed = null;
    requests.forEach((r) => client.addRequest(r));
    client.on('networkError', (e) => {
      const msg = String(e?.message || e).replace(/^.*Connection error:\s*/, '');
      failed = new Error(`No se pudo conectar con ${s.host}:${s.port} (${msg})`);
    });
    client.on('associationRejected', (r) => {
      failed = new Error(`El PACS rechaza la conexión${r?.reason ? ` (motivo ${r.reason})` : ''}: revisa los AE Title`);
    });
    client.on('closed', () => (failed ? reject(failed) : resolve()));
    setup?.(client);
    try {
      client.send(s.host, Number(s.port), s.callingAet || 'VISORDICOM', s.aet, opts());
    } catch (e) {
      reject(e);
    }
  });
}

async function saveDataset(dataset, dir) {
  await fs.mkdir(dir, { recursive: true });
  const sop = dataset.getElement('SOPInstanceUID') || dimse.Dataset.generateDerivedUid();
  const file = path.join(dir, `${sop}.dcm`);
  await new Promise((res, rej) => dataset.toFile(file, (err) => (err ? rej(err) : res())));
  return file;
}

// ------------------------------------------------------------ Storage SCP (para C-MOVE)
// Un servidor por puerto; reparte lo recibido al trabajo de descarga activo.
const servers = new Map(); // port -> { server, sink }

function ensureScp(port, aet, cacheDir) {
  let entry = servers.get(port);
  if (entry) { entry.aet = aet; entry.cacheDir = cacheDir; return entry; }
  entry = { server: null, sink: null, aet, cacheDir };
  class StoreScp extends Scp {
    associationRequested(association) {
      const called = association.getCalledAeTitle();
      if (entry.aet && called && called.trim() !== entry.aet) {
        this.sendAssociationReject(RejectResult.Permanent, RejectSource.ServiceUser, RejectReason.CalledAeNotRecognized);
        return;
      }
      association.getPresentationContexts().forEach((c) => {
        const ctx = association.getPresentationContext(c.id);
        const abs = ctx.getAbstractSyntaxUid();
        if (abs === SopClass.Verification || STORAGE.has(abs)) {
          // Se acepta la sintaxis que propone el PACS (normalmente la original).
          ctx.setResult(PresentationContextResult.Accept, ctx.getTransferSyntaxUids()[0]);
        } else {
          ctx.setResult(PresentationContextResult.RejectAbstractSyntaxNotSupported);
        }
      });
      this.sendAssociationAccept();
    }
    cEchoRequest(request, callback) {
      const r = CEchoResponse.fromRequest(request);
      r.setStatus(Status.Success);
      callback(r);
    }
    cStoreRequest(request, callback) {
      const r = CStoreResponse.fromRequest(request);
      const ds = request.getDataset();
      const study = ds.getElement('StudyInstanceUID') || 'desconocido';
      const series = ds.getElement('SeriesInstanceUID') || 'desconocida';
      saveDataset(ds, path.join(entry.cacheDir, study, series))
        .then((file) => { entry.sink?.(file); r.setStatus(Status.Success); callback(r); })
        .catch(() => { r.setStatus(Status.ProcessingFailure ?? 0x0110); callback(r); });
    }
    associationReleaseRequested() { this.sendAssociationReleaseResponse(); }
  }
  entry.server = new Server(StoreScp);
  entry.server.on('networkError', () => {});
  entry.server.listen(Number(port));
  servers.set(port, entry);
  return entry;
}

function closeAll() {
  for (const { server } of servers.values()) { try { server.close(); } catch { /* */ } }
  servers.clear();
}

// ------------------------------------------------------------ operaciones
function createDimse({ cacheDir }) {
  const cancelled = new Set();
  const active = new Map(); // jobId -> client

  return {
    async test(s) {
      const t0 = Date.now();
      let status = null;
      const req = new CEchoRequest();
      req.on('response', (r) => { status = r.getStatus(); });
      await run(s, [req]);
      if (status !== Status.Success) throw new Error(`C-ECHO sin respuesta correcta (${status === null ? 'sin respuesta' : hex(status)})`);
      return { ok: true, ms: Date.now() - t0 };
    },

    async search(s, q) {
      const wild = (x) => (x && !/[*?]/.test(x) ? `*${x}*` : x || '');
      const d = (x) => (x || '').replace(/-/g, '');
      const keys = {
        PatientName: wild(q.patientName?.trim()),
        PatientID: wild(q.patientId?.trim()),
        AccessionNumber: q.accession?.trim() || '',
        StudyDescription: wild(q.description?.trim()),
        ModalitiesInStudy: q.modality || '',
        StudyDate: q.dateFrom || q.dateTo ? `${d(q.dateFrom)}-${d(q.dateTo)}` : '',
        StudyTime: '',
        StudyInstanceUID: '',
        PatientBirthDate: '',
        PatientSex: '',
        ReferringPhysicianName: '',
        NumberOfStudyRelatedSeries: '',
        NumberOfStudyRelatedInstances: '',
      };
      const rows = [];
      let finalStatus = null;
      const req = CFindRequest.createStudyFindRequest(keys);
      req.on('response', (r) => {
        const st = r.getStatus();
        if (isPending(st) && r.hasDataset()) {
          const e = r.getDataset().getElements();
          const mods = e.ModalitiesInStudy;
          rows.push({
            studyUID: first(e.StudyInstanceUID),
            patientName: pn(e.PatientName),
            patientId: String(first(e.PatientID) || ''),
            birthDate: String(first(e.PatientBirthDate) || ''),
            sex: String(first(e.PatientSex) || ''),
            date: String(first(e.StudyDate) || ''),
            time: String(first(e.StudyTime) || ''),
            accession: String(first(e.AccessionNumber) || ''),
            description: String(first(e.StudyDescription) || ''),
            modalities: Array.isArray(mods) ? mods.join('/') : String(mods || ''),
            referring: pn(e.ReferringPhysicianName),
            series: first(e.NumberOfStudyRelatedSeries) ?? '',
            instances: first(e.NumberOfStudyRelatedInstances) ?? '',
          });
        } else if (!isPending(st)) finalStatus = st;
      });
      await run(s, [req]);
      if (finalStatus !== null && finalStatus !== Status.Success) throw new Error(`C-FIND terminó con estado ${hex(finalStatus)}`);
      const out = rows.filter((r) => r.studyUID).slice(0, q.limit || 500);
      out.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
      return out;
    },

    // Descarga un estudio con C-MOVE (hacia nuestro SCP) o C-GET (misma conexión).
    async retrieve(s, studyUID, { jobId, onProgress, onSeries }) {
      const method = s.method === 'C-GET' ? 'C-GET' : 'C-MOVE';
      const files = [];
      let counts = { done: 0, total: 0, failed: 0 };
      let finalStatus = null;
      const onResponse = (r) => {
        const st = r.getStatus();
        const completed = r.getCompleted?.() ?? 0;
        const remaining = r.getRemaining?.() ?? 0;
        const failures = r.getFailures?.() ?? 0;
        const warnings = r.getWarnings?.() ?? 0;
        // En las respuestas intermedias "remaining" incluye la imagen en curso; la final da el total exacto.
        const total = isPending(st) ? completed + remaining + failures + warnings : completed + failures + warnings;
        counts = { done: Math.max(files.length, completed), total, failed: failures };
        if (!isPending(st)) finalStatus = st;
        onProgress({ ...counts });
      };
      const dir = path.join(cacheDir, studyUID);
      if (method === 'C-MOVE') {
        const scp = ensureScp(Number(s.localPort) || 11112, s.callingAet || 'VISORDICOM', path.dirname(dir));
        scp.sink = (f) => { files.push(f); };
        const req = CMoveRequest.createStudyMoveRequest(s.callingAet || 'VISORDICOM', studyUID);
        req.on('response', onResponse);
        try {
          await run(s, [req], (c) => active.set(jobId, c));
        } finally {
          scp.sink = null;
        }
      } else {
        const req = CGetRequest.createStudyGetRequest(studyUID);
        req.on('response', onResponse);
        await run(s, [req], (client) => {
          active.set(jobId, client);
          client.on('cStoreRequest', (request, callback) => {
            const r = CStoreResponse.fromRequest(request);
            const ds = request.getDataset();
            saveDataset(ds, path.join(dir, ds.getElement('SeriesInstanceUID') || 'serie'))
              .then((f) => { files.push(f); r.setStatus(Status.Success); callback(r); })
              .catch(() => { r.setStatus(0x0110); callback(r); });
          });
        });
      }
      active.delete(jobId);
      const wasCancelled = cancelled.delete(jobId);
      // C-MOVE: el PACS puede tardar en cerrar su conexión de envío; esperamos un poco.
      await new Promise((r) => setTimeout(r, 300));
      if (!files.length && finalStatus !== Status.Success) {
        const why = finalStatus === 0xa801 ? 'el PACS no conoce el AE Title de destino (configura este equipo en el PACS)' : `estado ${finalStatus === null ? 'desconocido' : hex(finalStatus)}`;
        throw new Error(`${method} no recibió imágenes: ${why}`);
      }
      if (files.length) await onSeries(files);
      const res = { done: files.length, total: finalStatus === null ? Math.max(counts.total, files.length) : Math.max(counts.total, files.length), failed: counts.failed, cancelled: wasCancelled };
      onProgress({ ...res, finished: true });
      return res;
    },

    async store(s, refs, onProgress) {
      await initTranscoding();
      let sent = 0;
      let failed = 0;
      const errors = [];
      // De 50 en 50 para no abrir asociaciones enormes
      for (let i = 0; i < refs.length; i += 50) {
        const batch = refs.slice(i, i + 50).map((f) => {
          const req = new CStoreRequest(f);
          req.on('response', (r) => {
            const st = r.getStatus();
            if (st === Status.Success || (st & 0xf000) === 0xb000) sent++;
            else { failed++; if (errors.length < 3) errors.push(`estado ${hex(st)}`); }
            onProgress({ sent, failed, total: refs.length });
          });
          return req;
        });
        const before = sent + failed;
        await run(s, batch);
        // Archivos sin respuesta (p. ej. el PACS no acepta su sintaxis y no se pudo convertir)
        const missing = batch.length - (sent + failed - before);
        if (missing > 0) { failed += missing; if (errors.length < 3) errors.push(`${missing} sin respuesta del PACS`); onProgress({ sent, failed, total: refs.length }); }
      }
      return { sent, failed, total: refs.length, errors };
    },

    cancel(jobId) {
      cancelled.add(jobId);
      try { active.get(jobId)?.abort(); } catch { /* */ }
    },
  };
}

module.exports = { createDimse, closeAll };
