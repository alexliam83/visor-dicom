// Plataforma web (navegador, y base de la app de iPhone/iPad con Capacitor).
// No hay rutas de disco: cada archivo abierto se guarda en memoria como Blob y
// se identifica con una referencia "mem:N/nombre".
import { unzip } from 'fflate';
import { parseHeader, HEADER_BYTES, isZip } from '../core/dicomHeader.mjs';
import { createDicomwebClient } from '../core/dicomweb.mjs';

export function createWebPlatform() {
  const blobs = new Map(); // ref -> Blob
  let seq = 0;
  const handlers = { menu: [], 'scan-progress': [], 'studies-loaded': [], 'scan-status': [] };
  const emit = (ev, x) => handlers[ev].forEach((h) => h(x));
  const register = (blob, name) => {
    const ref = `mem:${++seq}/${name}`;
    blobs.set(ref, blob);
    return ref;
  };

  const unzipAsync = (u8) => new Promise((res, rej) => unzip(u8, (err, out) => (err ? rej(err) : res(out))));

  // entries: [{ blob, name, dir }]
  async function scanEntries(entries, depth = 0) {
    const out = [];
    let done = 0;
    const total = entries.length;
    for (const e of entries) {
      const head = new Uint8Array(await e.blob.slice(0, HEADER_BYTES).arrayBuffer());
      if (depth < 4 && (isZip(head) || /\.zip$/i.test(e.name))) {
        emit('scan-status', `Descomprimiendo ${e.name}…`);
        try {
          const files = await unzipAsync(new Uint8Array(await e.blob.arrayBuffer()));
          const inner = Object.entries(files)
            .filter(([n, d]) => !n.endsWith('/') && !n.startsWith('__MACOSX/') && !n.split('/').pop().startsWith('._') && d.length)
            .map(([n, d]) => ({ blob: new Blob([d]), name: n.split('/').pop(), dir: `${e.dir}/${e.name}/${n.split('/').slice(0, -1).join('/')}` }));
          out.push(...(await scanEntries(inner, depth + 1)));
        } catch (err) {
          emit('scan-status', `No se pudo abrir ${e.name}: ${err.message || err}`);
        }
      } else {
        const ref = register(e.blob, e.name);
        const h = await parseHeader(head, ref, {
          size: e.blob.size,
          dirKey: e.dir,
          readAll: async () => new Uint8Array(await e.blob.arrayBuffer()),
        });
        if (h) out.push(h); else blobs.delete(ref);
      }
      done++;
      if (depth === 0 && (done % 10 === 0 || done === total)) emit('scan-progress', { done, total });
    }
    return out;
  }

  const fromFiles = (files) => files.map((f) => ({
    blob: f,
    name: f.name,
    dir: (f.webkitRelativePath || '').split('/').slice(0, -1).join('/') || 'archivos',
  }));

  // Recorre carpetas soltadas (FileSystemEntry).
  async function walkEntry(entry, dir, out) {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ blob: file, name: file.name, dir });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walkEntry(child, `${dir}/${entry.name}`, out);
      }
    }
  }

  const native = !!window.Capacitor?.isNativePlatform?.();

  // iOS (Capacitor): las descargas no existen en el WebView; se guarda el
  // archivo en la caché de la app y se abre la hoja de compartir de iOS.
  async function shareNative(blob, name) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem');
    const { Share } = await import('@capacitor/share');
    const data = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1]);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
    const { uri } = await Filesystem.writeFile({ path: name, data, directory: Directory.Cache });
    try { await Share.share({ title: name, files: [uri] }); } catch { return false; } // cancelado
    return true;
  }

  function download(blob, name) {
    if (native) return shareNative(blob, name);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  }

  // ---------------------------------------------------------- DICOMweb
  const KEY = 'visor.dicomweb.servers';
  const instCache = new Map(); // study/series/sop -> ref
  const client = createDicomwebClient({
    fetch: (url, init) => window.fetch(url, init),
    storage: {
      async load() { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } },
      async save(list) { localStorage.setItem(KEY, JSON.stringify(list)); },
      // En navegador no hay almacén seguro: solo se ofusca. En iOS se usará el llavero.
      async encrypt(s) { return s ? 'b64:' + btoa(unescape(encodeURIComponent(s))) : ''; },
      async decrypt(s) { return s?.startsWith('b64:') ? decodeURIComponent(escape(atob(s.slice(4)))) : s || ''; },
    },
    cache: {
      async get(st, se, sop) { return instCache.get(`${st}/${se}/${sop}`) || null; },
      async put(st, se, sop, bytes) {
        const ref = register(new Blob([bytes]), `${sop}.dcm`);
        instCache.set(`${st}/${se}/${sop}`, ref);
        return ref;
      },
    },
    readFile: (ref) => blobs.get(ref).arrayBuffer(),
  });
  const progress = [];
  const wrap = async (fn) => { try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: e.message || String(e) }; } };

  return {
    kind: native ? 'ios' : 'web',
    canOpenFolders: 'webkitdirectory' in document.createElement('input'),
    capabilities: { dimse: false },
    on(event, cb) { handlers[event].push(cb); },

    openFiles(kind) {
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        if (kind === 'folder') input.webkitdirectory = true;
        input.style.display = 'none';
        document.body.appendChild(input);
        input.addEventListener('change', async () => {
          const files = [...input.files];
          input.remove();
          resolve(files.length ? await scanEntries(fromFiles(files)) : []);
        });
        input.addEventListener('cancel', () => { input.remove(); resolve([]); });
        input.click();
      });
    },

    scanDrop(dt) {
      // Todo se lee en el acto: el navegador vacía dataTransfer al acabar el evento.
      const files = [...(dt.files || [])];
      const items = [...(dt.items || [])];
      const entries = items.map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
      if (entries.length && entries.some((en) => en.isDirectory)) {
        return (async () => {
          const out = [];
          try {
            for (const en of entries) await walkEntry(en, 'soltado', out);
          } catch (err) {
            // Safari puede fallar al recorrer entradas; si no hay carpetas, sirven los archivos.
            if (!files.length) throw err;
            return scanEntries(fromFiles(files));
          }
          return scanEntries(out);
        })();
      }
      return files.length ? scanEntries(fromFiles(files)) : null;
    },

    // Para pruebas y para archivos que llegan por otras vías (compartir, iOS)
    scanBlobs: (list) => scanEntries(list.map((x) => ({ blob: x.blob, name: x.name, dir: x.dir || 'archivos' }))),
    readFile: async (ref) => {
      const b = blobs.get(ref);
      if (!b) throw new Error('Archivo no disponible: ' + ref);
      return b.arrayBuffer();
    },
    savePng: async (dataUrl, name) => download(await (await fetch(dataUrl)).blob(), name),
    saveText: async (text, name) => download(new Blob([text], { type: 'text/plain;charset=utf-8' }), name),
    setTheme() {},

    dicomweb: {
      servers: () => wrap(() => client.servers()),
      save: (srv) => wrap(() => client.save(srv)),
      remove: (id) => wrap(() => client.remove(id)),
      test: (id) => wrap(() => client.test(id)),
      search: (id, q) => wrap(() => client.search(id, q)),
      retrieve: (id, studyUID, jobId) => wrap(() => client.retrieve(id, studyUID, {
        jobId,
        onProgress: (p) => progress.forEach((cb) => cb({ jobId, studyUID, ...p })),
        onSeries: async (refs) => {
          const headers = [];
          for (const ref of refs) {
            const b = blobs.get(ref);
            const h = await parseHeader(new Uint8Array(await b.slice(0, HEADER_BYTES).arrayBuffer()), ref, { size: b.size, dirKey: studyUID, readAll: async () => new Uint8Array(await b.arrayBuffer()) });
            if (h) headers.push(h);
          }
          emit('studies-loaded', headers);
        },
      })),
      store: (id, refs, jobId) => wrap(() => client.store(id, refs, (p) => progress.forEach((cb) => cb({ jobId, ...p })))),
      cancel: (jobId) => client.cancel(jobId),
      onProgress: (cb) => progress.push(cb),
    },
  };
}
