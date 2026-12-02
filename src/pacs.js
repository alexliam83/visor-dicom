// Ventana PACS / DICOMweb: servidores, búsqueda QIDO-RS, descarga WADO-RS y envío STOW-RS.
const $ = (id) => document.getElementById(id);
import { platform } from './platform/index.js';

const dw = platform.dicomweb;

const fmtDate = (d) => (d && d.length === 8 ? `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : d || '');
const isoDay = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return d.toISOString().slice(0, 10);
};

export function createPacsWindow({ toast, getCurrentStudyFiles }) {
  const dlg = $('pacsDialog');
  const state = { servers: [], editing: null, rows: [], selected: new Set(), jobs: new Map() };
  const LAST = 'pacs.lastServer';

  const current = () => state.servers.find((s) => s.id === $('pacsServer').value);

  async function call(p) {
    const r = await p;
    if (!r.ok) throw new Error(r.error);
    return r.data;
  }

  // ---------------------------------------------------------- Servidores
  async function loadServers(selectId) {
    state.servers = await call(dw.servers());
    const sel = $('pacsServer');
    sel.innerHTML = '';
    state.servers.forEach((s) => {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = s.name;
      sel.appendChild(o);
    });
    let last = selectId;
    if (!last) { try { last = localStorage.getItem(LAST); } catch { /* */ } }
    if (state.servers.some((s) => s.id === last)) sel.value = last;
    if (!state.servers.length) {
      const o = document.createElement('option');
      o.textContent = 'Sin servidores';
      o.value = '';
      sel.appendChild(o);
    }
    renderServerList();
    ['pacsTest', 'pacsGet', 'pacsSend'].forEach((id) => { $(id).disabled = !state.servers.length; });
    $('pacsSearch').querySelector('[type=submit]').disabled = !state.servers.length;
  }

  function renderServerList() {
    const host = $('pacsServerList');
    host.innerHTML = state.servers.length ? '' : '<span class="muted">Todavía no hay servidores.</span>';
    state.servers.forEach((s) => {
      const d = document.createElement('div');
      d.className = 'srv' + (state.editing?.id === s.id ? ' on' : '');
      d.tabIndex = 0;
      d.innerHTML = '<div><b></b><small></small></div>';
      d.querySelector('b').textContent = s.name;
      d.querySelector('small').textContent = s.type === 'dimse' ? `DICOM · ${s.aet}@${s.host}:${s.port}` : s.url;
      d.onclick = () => editServer(s);
      host.appendChild(d);
    });
  }

  function editServer(s) {
    state.editing = s || { auth: 'none' };
    const f = $('pacsForm');
    f.hidden = false;
    $('pacsFormTitle').textContent = s ? 'Editar servidor' : 'Nuevo servidor';
    ['name', 'url', 'qidoUrl', 'wadoUrl', 'stowUrl', 'user'].forEach((k) => { f.elements[k].value = s?.[k] || ''; });
    f.elements.auth.value = s?.auth || 'none';
    f.elements.password.value = '';
    f.elements.token.value = '';
    f.elements.password.placeholder = s?.hasPassword ? '(guardada; escribe para cambiarla)' : '';
    f.elements.token.placeholder = s?.hasToken ? '(guardado; escribe para cambiarlo)' : '';
    f.elements.insecure.checked = !!s?.insecure;
    f.elements.type.value = s?.type || 'dicomweb';
    f.elements.aet.value = s?.aet || '';
    f.elements.host.value = s?.host || '';
    f.elements.port.value = s?.type === 'dimse' ? s.port : '';
    f.elements.callingAet.value = s?.type === 'dimse' ? s.callingAet : '';
    f.elements.method.value = s?.method || 'C-MOVE';
    f.elements.localPort.value = s?.type === 'dimse' ? s.localPort : '';
    syncType();
    $('pacsDelete').hidden = !s;
    syncAuth();
    renderServerList();
    f.elements.name.focus();
  }

  function syncAuth() {
    const a = $('pacsForm').elements.auth.value;
    $('pacsForm').querySelectorAll('[data-auth]').forEach((el) => { el.hidden = el.dataset.auth !== a; });
  }

  // DICOM clásico necesita sockets TCP: solo en escritorio.
  const canDimse = !!platform.capabilities?.dimse;
  if (!canDimse) {
    const opt = $('pacsForm').elements.type.querySelector('option[value="dimse"]');
    opt.disabled = true;
    opt.textContent += ' — solo en escritorio';
  }
  function syncType() {
    const f = $('pacsForm').elements;
    $('pacsForm').querySelectorAll('[data-type]').forEach((el) => { el.hidden = el.dataset.type !== f.type.value; });
    $('pacsForm').querySelectorAll('[data-method]').forEach((el) => { el.hidden = el.dataset.method !== f.method.value; });
  }
  $('pacsForm').elements.type.addEventListener('change', syncType);
  $('pacsForm').elements.method.addEventListener('change', syncType);
  $('pacsForm').elements.auth.addEventListener('change', syncAuth);
  $('pacsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const type = f.type.value;
    if (type === 'dicomweb' && !f.url.value.trim()) return toast('Falta la URL base DICOMweb');
    if (type === 'dimse' && (!f.aet.value.trim() || !f.host.value.trim())) return toast('Faltan el AE Title y el host del PACS');
    try {
      const s = await call(dw.save({
        id: state.editing?.id, name: f.name.value, type, url: f.url.value, qidoUrl: f.qidoUrl.value, wadoUrl: f.wadoUrl.value,
        stowUrl: f.stowUrl.value, auth: f.auth.value, user: f.user.value, password: f.password.value, token: f.token.value,
        insecure: f.insecure.checked, aet: f.aet.value, host: f.host.value, port: f.port.value, callingAet: f.callingAet.value,
        method: f.method.value, localPort: f.localPort.value,
      }));
      await loadServers(s.id);
      editServer(state.servers.find((x) => x.id === s.id));
      toast('Servidor guardado');
    } catch (err) { toast('No se pudo guardar: ' + err.message, 5000); }
  });
  $('pacsDelete').onclick = async () => {
    if (!state.editing?.id) return;
    await call(dw.remove(state.editing.id));
    state.editing = null;
    $('pacsForm').hidden = true;
    await loadServers();
    toast('Servidor eliminado');
  };
  $('pacsNew').onclick = () => editServer(null);
  $('pacsManage').onclick = () => {
    const p = $('pacsServers');
    p.hidden = !p.hidden;
    if (!p.hidden && !state.servers.length) editServer(null);
  };
  $('pacsServer').onchange = () => { try { localStorage.setItem(LAST, $('pacsServer').value); } catch { /* */ } };
  $('pacsTest').onclick = async () => {
    const s = current();
    if (!s) return;
    $('pacsTest').disabled = true;
    try {
      const r = await call(dw.test(s.id));
      toast(`Conexión correcta con ${s.name} (${r.ms} ms)`);
    } catch (err) { toast(err.message, 6000); }
    $('pacsTest').disabled = false;
  };

  // ---------------------------------------------------------- Búsqueda
  document.querySelectorAll('.pacs-quick .chip').forEach((b) => {
    b.onclick = () => {
      const f = $('pacsSearch').elements;
      const r = b.dataset.range;
      if (r === 'all') { f.dateFrom.value = ''; f.dateTo.value = ''; } else {
        const n = +r;
        f.dateFrom.value = isoDay(n);
        f.dateTo.value = n === 1 ? isoDay(1) : isoDay(0);
      }
      $('pacsSearch').requestSubmit();
    };
  });

  $('pacsSearch').addEventListener('submit', async (e) => {
    e.preventDefault();
    const s = current();
    if (!s) { $('pacsServers').hidden = false; editServer(null); return; }
    const f = e.target.elements;
    const q = Object.fromEntries(['patientName', 'patientId', 'accession', 'description', 'modality', 'dateFrom', 'dateTo'].map((k) => [k, f[k].value]));
    $('pacsEmpty').hidden = false;
    $('pacsEmpty').textContent = 'Buscando…';
    $('pacsBody').innerHTML = '';
    try {
      state.rows = await call(dw.search(s.id, q));
      state.selected.clear();
      render();
    } catch (err) {
      state.rows = [];
      render();
      $('pacsEmpty').hidden = false;
      $('pacsEmpty').textContent = err.message;
    }
  });

  function render() {
    const body = $('pacsBody');
    body.innerHTML = '';
    $('pacsEmpty').hidden = state.rows.length > 0;
    if (!state.rows.length) $('pacsEmpty').textContent = 'No hay estudios que coincidan.';
    state.rows.forEach((r) => {
      const tr = document.createElement('tr');
      tr.dataset.uid = r.studyUID;
      if (state.selected.has(r.studyUID)) tr.className = 'sel';
      const cells = [
        ['', ''], ['', r.patientName || '(sin nombre)'], ['', r.patientId], ['', fmtDate(r.date)], ['', r.modalities],
        ['', r.description], ['', r.accession], ['num', String(r.series)], ['num', String(r.instances)],
      ];
      cells.forEach(([cls, text], i) => {
        const td = document.createElement('td');
        td.className = cls;
        if (i === 0) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = state.selected.has(r.studyUID);
          cb.setAttribute('aria-label', 'Seleccionar estudio');
          cb.onclick = (ev) => { ev.stopPropagation(); toggle(r.studyUID, cb.checked); };
          td.appendChild(cb);
        } else td.textContent = text;
        tr.appendChild(td);
      });
      const st = document.createElement('td');
      st.className = 'stcell';
      tr.appendChild(st);
      tr.onclick = () => { state.selected.clear(); toggle(r.studyUID, true); };
      tr.ondblclick = () => retrieve([r.studyUID]);
      body.appendChild(tr);
      paintJob(r.studyUID);
    });
    $('pacsCount').textContent = `${state.rows.length} estudio${state.rows.length === 1 ? '' : 's'}${state.rows.length >= 200 ? ' (límite alcanzado: afina la búsqueda)' : ''}`;
    $('pacsAll').checked = state.rows.length > 0 && state.selected.size === state.rows.length;
  }

  function toggle(uid, on) {
    if (on) state.selected.add(uid); else state.selected.delete(uid);
    render();
  }
  $('pacsAll').onchange = (e) => {
    state.selected = new Set(e.target.checked ? state.rows.map((r) => r.studyUID) : []);
    render();
  };

  // ---------------------------------------------------------- Descarga
  function paintJob(uid) {
    const tr = $('pacsBody').querySelector(`tr[data-uid="${CSS.escape(uid)}"]`);
    const job = state.jobs.get(uid);
    if (!tr || !job) return;
    const td = tr.querySelector('.stcell');
    const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
    let text = 'En cola…';
    let cls = 'st';
    if (job.error && !job.finished) text = job.error;
    if (job.total) text = `${job.done}/${job.total}${job.failed ? ` · ${job.failed} fallos` : ''}`;
    if (job.finished) { text = job.cancelled ? 'Cancelado' : job.failed ? `Abierto con ${job.failed} fallos` : 'Abierto'; cls += job.failed || job.cancelled ? ' err' : ' ok'; }
    if (job.fatal) { text = job.fatal; cls += ' err'; }
    td.innerHTML = '<div></div><div class="bar"><i></i></div>';
    td.firstChild.className = cls;
    td.firstChild.textContent = text;
    td.firstChild.title = job.error || job.fatal || '';
    td.querySelector('.bar i').style.width = pct + '%';
    td.querySelector('.bar').hidden = !!job.finished || !!job.fatal;
  }

  dw.onProgress((p) => {
    const uid = p.studyUID;
    if (!uid) return storeProgress(p);
    const job = state.jobs.get(uid);
    if (!job) return;
    Object.assign(job, p);
    paintJob(uid);
  });

  async function retrieve(uids) {
    const s = current();
    if (!s || !uids.length) return;
    for (const uid of uids) {
      const prev = state.jobs.get(uid);
      if (prev && !prev.finished && !prev.fatal) continue;
      state.jobs.set(uid, { done: 0, total: 0, failed: 0 });
      paintJob(uid);
    }
    // De uno en uno para no saturar al servidor; el primero se ve enseguida.
    for (const uid of uids) {
      const job = state.jobs.get(uid);
      if (job.started) continue;
      job.started = true;
      const r = await dw.retrieve(s.id, uid, uid);
      if (!r.ok) { job.fatal = r.error; paintJob(uid); toast(r.error, 6000); }
    }
  }
  $('pacsGet').onclick = () => {
    const uids = state.selected.size ? [...state.selected] : [];
    if (!uids.length) return toast('Selecciona uno o varios estudios');
    retrieve(uids);
  };

  // ---------------------------------------------------------- Envío (STOW-RS)
  let storeJob = null;
  function storeProgress(p) {
    if (p.jobId !== storeJob) return;
    $('pacsCount').textContent = `Enviando… ${p.sent}/${p.total}${p.failed ? ` · ${p.failed} fallos` : ''}`;
  }
  $('pacsSend').onclick = async () => {
    const s = current();
    const study = getCurrentStudyFiles();
    if (!s) return;
    if (!study || !study.files.length) return toast('No hay ningún estudio abierto en el visor');
    if (!window.confirm(`¿Enviar «${study.label}» (${study.files.length} imágenes) a ${s.name}?`)) return;
    storeJob = 'store-' + Date.now();
    $('pacsSend').disabled = true;
    const r = await dw.store(s.id, study.files, storeJob);
    $('pacsSend').disabled = false;
    if (!r.ok) return toast('Error al enviar: ' + r.error, 6000);
    const { sent, failed, errors } = r.data;
    $('pacsCount').textContent = `Enviadas ${sent} imágenes${failed ? `, ${failed} rechazadas` : ''}`;
    toast(failed ? `Enviadas ${sent}, rechazadas ${failed}${errors[0] ? ': ' + errors[0] : ''}` : `Estudio enviado (${sent} imágenes)`, 6000);
  };

  $('pacsClose').onclick = () => dlg.close();

  return {
    async open() {
      if (!dlg.open) dlg.showModal();
      await loadServers();
      if (!state.servers.length) { $('pacsServers').hidden = false; editServer(null); }
    },
  };
}
