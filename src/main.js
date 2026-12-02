import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import './style.css';

import {
  Enums, cache, volumeLoader, imageLoader, metaData, eventTarget, setVolumesForViewports, utilities as csUtils, CONSTANTS,
} from '@cornerstonejs/core';
import { wadouri } from '@cornerstonejs/dicom-image-loader';
import {
  cst, initCornerstone, renderingEngine, setPrimaryTool, ensureMprGroups, activateCrosshairs, cpuOnly,
  RENDERING_ENGINE_ID, STACK_GROUP, MPR_GROUP, VR_GROUP, TOOL_LABELS,
} from './cs.js';
import { icon } from './icons.js';
import { createTagsWindow } from './tags.js';
import { registerFixes, ensurePart10 } from './fixes.js';
import { createPacsWindow } from './pacs.js';
import { platform } from './platform/index.js';

const $ = (id) => document.getElementById(id);
const { ToolGroupManager, synchronizers, SynchronizerManager, annotation } = cst;

// ---------------------------------------------------------------- Estado
const S = {
  studies: new Map(),      // studyUID -> estudio
  currentStudy: null,
  layout: [2, 2],          // [columnas, filas]
  viewports: [],           // { id, root, el, seriesUID, ov:{...} }
  active: 0,
  maximized: null,
  tool: 'wl',
  sync: false,
  mpr: null,               // { seriesUID, volumeId, ids }
  playing: new Set(),
  pathToId: new Map(),     // ruta -> imageId base (dicomfile:N)
  idToPath: new Map(),     // imageId base -> ruta
};

const PRESETS = [
  ['Por defecto', null], ['Pulmón', [1500, -600]], ['Mediastino', [350, 40]], ['Hueso', [2000, 500]],
  ['Cerebro', [80, 40]], ['Abdomen', [400, 50]], ['Hígado', [150, 30]], ['Columna', [1800, 400]],
];

const TOOL_GROUPS = [
  ['Navegación', [['wl', 'Ventana/nivel (W)'], ['pan', 'Desplazar (P)'], ['zoom', 'Zoom (Z)'], ['scroll', 'Recorrer cortes (S)'], ['mag', 'Lupa (M)']]],
  ['Medidas', [['len', 'Longitud (L)'], ['ang', 'Ángulo (A)'], ['cobb', 'Ángulo de Cobb'], ['ell', 'ROI elíptica (E)'], ['rect', 'ROI rectangular (R)'], ['free', 'ROI a mano alzada (F)'], ['probe', 'Sonda (O)'], ['arrow', 'Flecha con texto (T)'], ['bidir', 'Bidireccional']]],
  ['Imagen', [['inv', 'Invertir (I)'], ['rot', 'Rotar 90°'], ['flip', 'Voltear horizontal (H)'], ['flipv', 'Voltear vertical (V)'], ['reset', 'Restablecer (Inicio)'], ['erase', 'Borrar mediciones']]],
  ['Avanzado', [['mpr', 'MPR (reconstrucción multiplanar)'], ['3d', 'Volumen 3D'], ['sync', 'Sincronizar series'], ['tags', 'Etiquetas DICOM (Ctrl+T)']]],
];
const ACTIONS = new Set(['inv', 'rot', 'flip', 'flipv', 'reset', 'erase', 'mpr', '3d', 'sync', 'tags']);

// ---------------------------------------------------------------- Pantallas táctiles
const COARSE = window.matchMedia('(pointer: coarse)').matches;
function setDrawer(side, on) {
  document.body.classList.toggle('show-' + side, on);
  $('scrim').hidden = !document.body.classList.contains('show-left') && !document.body.classList.contains('show-right');
}

// ---------------------------------------------------------------- Utilidades
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
const fmtDate = (d) => (d && d.length === 8 ? `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : d || '');
const num = (v, d = 1) => (v === undefined || v === null || Number.isNaN(+v) ? '' : (+v).toFixed(d).replace('.', ','));
const baseId = (id) => id.replace(/[?&]frame=\d+$/, '');
const dsFor = (imageId) => {
  try { return wadouri.dataSetCacheManager.get(wadouri.parseImageId(imageId).url); } catch { return null; }
};
function ageFrom(birth, at) {
  if (!birth || birth.length !== 8) return '';
  const b = new Date(+birth.slice(0, 4), +birth.slice(4, 6) - 1, +birth.slice(6, 8));
  const a = at && at.length === 8 ? new Date(+at.slice(0, 4), +at.slice(4, 6) - 1, +at.slice(6, 8)) : new Date();
  let y = a.getFullYear() - b.getFullYear();
  if (a < new Date(a.getFullYear(), b.getMonth(), b.getDate())) y--;
  return y >= 0 ? `${y} a` : '';
}

function askText(label, value) {
  const d = $('promptDialog');
  $('promptLabel').textContent = label;
  $('promptInput').value = value || '';
  d.returnValue = '';
  d.showModal();
  $('promptInput').focus();
  return new Promise((res) => {
    d.addEventListener('close', () => res(d.returnValue === 'ok' ? $('promptInput').value : null), { once: true });
  });
}

// ---------------------------------------------------------------- Tema
const THEMES = [['system', 'Tema del sistema'], ['light', 'Tema claro'], ['dark', 'Tema oscuro']];
const mq = window.matchMedia('(prefers-color-scheme: dark)');
function getThemeMode() {
  try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; }
}
function applyTheme(mode) {
  try { localStorage.setItem('theme', mode); } catch { /* sin almacenamiento */ }
  platform.setTheme(mode);
  const dark = mode === 'dark' || (mode === 'system' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelectorAll('#themes .ibtn').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-pressed', b.dataset.mode === mode);
  });
}
mq.addEventListener('change', () => applyTheme(getThemeMode()));

// ---------------------------------------------------------------- Barra superior
function buildToolbar() {
  const host = $('toolGroups');
  TOOL_GROUPS.forEach(([label, tools]) => {
    const g = document.createElement('div');
    g.className = 'group';
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    tools.forEach(([key, title]) => {
      const b = document.createElement('button');
      b.className = 'ibtn';
      b.dataset.key = key;
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = icon(key);
      b.onclick = () => onTool(key);
      g.appendChild(b);
    });
    host.appendChild(g);
  });
  [['1×1', [1, 1]], ['1×2', [2, 1]], ['2×2', [2, 2]], ['2×3', [3, 2]], ['3×3', [3, 3]]].forEach(([label, dims]) => {
    const b = document.createElement('button');
    b.className = 'tbtn';
    b.textContent = label;
    b.title = `Disposición ${label}`;
    b.dataset.dims = dims.join('x');
    b.onclick = () => setLayout(dims);
    $('layouts').appendChild(b);
  });
  THEMES.forEach(([mode, title]) => {
    const b = document.createElement('button');
    b.className = 'ibtn';
    b.dataset.mode = mode;
    b.title = title;
    b.setAttribute('aria-label', title);
    b.innerHTML = icon(mode);
    b.onclick = () => applyTheme(mode);
    $('themes').appendChild(b);
  });
  PRESETS.forEach(([name, wl], i) => {
    const b = document.createElement('button');
    b.className = 'preset';
    b.dataset.name = name;
    b.title = `Tecla ${i + 1}`;
    b.innerHTML = `<span>${name}</span><small>${wl ? wl.join('/') : 'del archivo'}</small>`;
    b.onclick = () => applyPreset(wl);
    $('presets').appendChild(b);
  });
  $('btnCine').innerHTML = icon('play', 16);
  refreshToolbar();
}

function refreshToolbar() {
  document.querySelectorAll('#toolGroups .ibtn').forEach((b) => {
    const k = b.dataset.key;
    b.classList.toggle('on', k === S.tool || (k === 'sync' && S.sync) || ((k === 'mpr' || k === '3d') && !!S.mpr));
    if ((k === 'mpr' || k === '3d') && cpuOnly) { b.disabled = true; b.title = 'MPR y 3D necesitan aceleración gráfica (WebGL)'; }
  });
  document.querySelectorAll('#layouts .tbtn').forEach((b) => b.classList.toggle('on', b.dataset.dims === S.layout.join('x') && !S.mpr));
  $('syncPill').hidden = !S.sync;
}

function onTool(key) {
  if (ACTIONS.has(key)) return doAction(key);
  if (S.mpr) exitMpr();
  S.tool = key;
  setPrimaryTool(key);
  refreshToolbar();
}

// ---------------------------------------------------------------- Carga de estudios
function addInstances(list) {
  let added = 0;
  for (const h of list) {
    let st = S.studies.get(h.studyInstanceUID);
    if (!st) {
      st = {
        uid: h.studyInstanceUID, patientName: h.patientName || '(sin nombre)', patientId: h.patientId,
        birth: h.patientBirthDate, sex: h.patientSex, date: h.studyDate, desc: h.studyDescription,
        accession: h.accessionNumber, institution: h.institution, series: new Map(),
      };
      S.studies.set(st.uid, st);
    }
    let se = st.series.get(h.seriesInstanceUID);
    if (!se) {
      se = { uid: h.seriesInstanceUID, studyUID: st.uid, modality: h.modality, number: h.seriesNumber, desc: h.seriesDescription, instances: [], imageIds: null, sops: new Set() };
      st.series.set(se.uid, se);
    }
    if (se.sops.has(h.sopInstanceUID)) continue;
    se.sops.add(h.sopInstanceUID);
    se.instances.push(h);
    se.imageIds = null;
    added++;
  }
  for (const st of S.studies.values()) {
    for (const se of st.series.values()) {
      se.instances.sort((a, b) => a.instanceNumber - b.instanceNumber || (a.sliceLocation || 0) - (b.sliceLocation || 0));
      se.frames = se.instances.reduce((n, i) => n + (i.numberOfFrames || 1), 0);
    }
  }
  $('status').textContent = `${S.studies.size} estudio${S.studies.size === 1 ? '' : 's'} · local`;
  renderStudies();
  if (added && !S.currentStudy) selectStudy(list[0].studyInstanceUID, true);
  else if (added) {
    // Lo nuevo de otro estudio pasa a ser el estudio seleccionado.
    const newStudy = list[list.length - 1].studyInstanceUID;
    if (newStudy !== S.currentStudy) selectStudy(newStudy, false);
    else renderSeries();
    fillEmptyViewports();
  }
  return added;
}

// Coloca en los visores vacíos las series del estudio actual que aún no se ven.
function fillEmptyViewports() {
  const st = S.studies.get(S.currentStudy);
  if (!st || S.mpr) return;
  const shown = new Set(S.viewports.map((v) => v.seriesUID));
  const rest = sortedSeries(st).filter((s) => !shown.has(s.uid));
  S.viewports.forEach((v, i) => { if (!v.seriesUID && rest.length) loadSeriesInto(i, rest.shift().uid); });
}

async function openDialog(kind) {
  const list = await platform.openFiles(kind);
  handleScan(list);
}
function handleScan(list) {
  $('progress').style.width = '0';
  if (!list || !list.length) return toast('No se encontraron archivos DICOM');
  const n = addInstances(list);
  toast(n ? `${n} imágenes cargadas` : 'Esas imágenes ya estaban abiertas');
}

function sortedSeries(st) {
  return [...st.series.values()].sort((a, b) => a.number - b.number);
}

function renderStudies() {
  const q = $('search').value.trim().toLowerCase();
  const host = $('studies');
  host.innerHTML = '';
  for (const st of S.studies.values()) {
    const text = `${st.patientName} ${st.patientId} ${st.desc} ${fmtDate(st.date)} ${st.accession}`.toLowerCase();
    if (q && !text.includes(q)) continue;
    const d = document.createElement('div');
    d.className = 'study' + (st.uid === S.currentStudy ? ' on' : '');
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    const age = ageFrom(st.birth, st.date);
    d.innerHTML = `<b></b><span class="a"></span><span class="b"></span>`;
    d.querySelector('b').textContent = st.patientName.toUpperCase();
    d.querySelector('.a').textContent = [`ID ${st.patientId || '—'}`, st.sex, age].filter(Boolean).join(' · ');
    d.querySelector('.b').textContent = [st.desc || 'Sin descripción', fmtDate(st.date)].filter(Boolean).join(' · ');
    d.onclick = () => selectStudy(st.uid, false);
    d.onkeydown = (e) => { if (e.key === 'Enter') selectStudy(st.uid, false); };
    host.appendChild(d);
  }
  $('emptySide').hidden = S.studies.size > 0;
}

function selectStudy(uid, autoload) {
  if (!autoload && S.currentStudy !== uid) setDrawer('right', false);
  S.currentStudy = uid;
  renderStudies();
  renderSeries();
  if (autoload) {
    const series = sortedSeries(S.studies.get(uid));
    S.viewports.forEach((v, i) => { if (series[i]) loadSeriesInto(i, series[i].uid); });
  }
}

const thumbDone = new Set();
function renderSeries() {
  const host = $('series');
  host.innerHTML = '';
  const st = S.studies.get(S.currentStudy);
  if (!st) return;
  const shown = new Set(S.viewports.map((v) => v.seriesUID));
  const queue = [];
  sortedSeries(st).forEach((se) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'thumb' + (shown.has(se.uid) ? ' on' : '');
    b.draggable = true;
    b.title = 'Doble clic o arrastrar a un visor';
    b.innerHTML = `<div class="img"><canvas width="128" height="128"></canvas><span class="mod"></span><span class="cnt"></span></div><span class="name"></span>`;
    b.querySelector('.mod').textContent = se.modality;
    b.querySelector('.cnt').textContent = se.frames;
    b.querySelector('.name').textContent = `S${se.number} · ${se.desc || 'Sin descripción'}`;
    b.ondblclick = () => loadSeriesInto(S.active, se.uid);
    // Con el dedo no se puede arrastrar: un toque carga la serie en el visor activo.
    b.onclick = () => {
      if (COARSE || !S.viewports[S.active]?.seriesUID) loadSeriesInto(S.active, se.uid);
      if (COARSE || window.innerWidth <= 900) setDrawer('left', false);
    };
    b.ondragstart = (e) => { e.dataTransfer.setData('text/x-series', se.uid); e.dataTransfer.effectAllowed = 'copy'; };
    host.appendChild(b);
    queue.push([se, b.querySelector('canvas')]);
  });
  // Miniaturas de una en una para no saturar.
  (async () => {
    for (const [se, canvas] of queue) {
      try {
        const inst = se.instances[Math.floor(se.instances.length / 2)];
        const id = await fileImageId(inst.path);
        const frameId = inst.numberOfFrames > 1 ? `${id}?frame=1` : id;
        await csUtils.loadImageToCanvas({ canvas, imageId: frameId, thumbnail: true });
        thumbDone.add(se.uid);
      } catch { /* serie no renderizable (SR, PDF…) */ }
    }
  })();
}

async function fileImageId(path) {
  let id = S.pathToId.get(path);
  if (id) return id;
  const buf = ensurePart10(await platform.readFile(path));
  const file = new File([buf], path.split(/[\\/]/).pop());
  id = wadouri.fileManager.add(file);
  S.pathToId.set(path, id);
  S.idToPath.set(id, path);
  return id;
}

async function getImageIds(se) {
  if (se.imageIds) return se.imageIds;
  const ids = [];
  const CONC = 12;
  const insts = se.instances;
  const bases = new Array(insts.length);
  for (let i = 0; i < insts.length; i += CONC) {
    await Promise.all(insts.slice(i, i + CONC).map(async (inst, k) => { bases[i + k] = await fileImageId(inst.path); }));
  }
  insts.forEach((inst, i) => {
    const n = inst.numberOfFrames || 1;
    if (n > 1) for (let f = 1; f <= n; f++) ids.push(`${bases[i]}?frame=${f}`);
    else ids.push(bases[i]);
  });
  se.imageIds = ids;
  return ids;
}

function findSeries(uid) {
  for (const st of S.studies.values()) if (st.series.has(uid)) return [st, st.series.get(uid)];
  return [null, null];
}

// ---------------------------------------------------------------- Rejilla de visores
function setLayout(dims) {
  if (S.mpr) exitMpr();
  S.layout = dims;
  S.maximized = null;
  buildGrid();
  refreshToolbar();
}

function buildGrid(prevOverride) {
  const prev = prevOverride || S.viewports.map((v) => {
    const vp = renderingEngine.getViewport(v.id);
    return { seriesUID: v.seriesUID, index: vp && v.seriesUID ? vp.getCurrentImageIdIndex() : 0 };
  });
  teardownStack();
  const [cols, rows] = S.layout;
  const grid = $('grid');
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  grid.innerHTML = '';
  const g = ToolGroupManager.getToolGroup(STACK_GROUP);
  S.viewports = [];
  for (let i = 0; i < cols * rows; i++) {
    const root = document.createElement('div');
    root.className = 'vp';
    root.innerHTML = `<div class="el"></div><div class="hint">Arrastra aquí una serie<br>o haz doble clic en su miniatura</div>
      <div class="ov tl"></div><div class="ov tr"></div><div class="ov bl"></div><div class="ov br"></div>
      <div class="ov o ol"></div><div class="ov o or"></div><div class="ov o ot"></div><div class="ov o ob"></div>
      <div class="sb" hidden><i></i></div>`;
    grid.appendChild(root);
    const el = root.querySelector('.el');
    el.oncontextmenu = (e) => e.preventDefault();
    const v = { id: `vp${i}`, root, el, seriesUID: null, ov: {} };
    ['tl', 'tr', 'bl', 'br', 'ol', 'or', 'ot', 'ob'].forEach((k) => { v.ov[k] = root.querySelector('.ov.' + k); });
    S.viewports.push(v);
    renderingEngine.enableElement({ viewportId: v.id, type: Enums.ViewportType.STACK, element: el, defaultOptions: { background: [0, 0, 0] } });
    g.addViewport(v.id, RENDERING_ENGINE_ID);
    root.addEventListener('pointerdown', () => setActive(i), true);
    // Doble toque (iOS no genera dblclick de forma fiable). Algunos navegadores
    // sí lo generan además: se ignora si acaba de gestionarse el doble toque.
    let lastTap = 0;
    let touchToggledAt = -1e9;
    root.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || !e.isPrimary) return;
      const now = e.timeStamp;
      if (now - lastTap < 300) { lastTap = 0; touchToggledAt = now; toggleMaximize(i); } else lastTap = now;
    });
    root.addEventListener('dblclick', (e) => {
      if (e.timeStamp - touchToggledAt < 600) return;
      if (e.target.closest('.el')) toggleMaximize(i);
    });
    root.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('text/x-series')) { e.preventDefault(); root.classList.add('dragover'); } });
    root.addEventListener('dragleave', () => root.classList.remove('dragover'));
    root.addEventListener('drop', (e) => {
      const uid = e.dataTransfer.getData('text/x-series');
      root.classList.remove('dragover');
      if (uid) { e.preventDefault(); e.stopPropagation(); setActive(i); loadSeriesInto(i, uid); }
    });
    el.addEventListener(Enums.Events.IMAGE_RENDERED, () => updateOverlay(i));
    el.addEventListener(Enums.Events.STACK_NEW_IMAGE, () => { if (i === S.active) { updateSlider(); if (tagsWin.follow()) tagsWin.refresh(); } });
  }
  S.active = Math.min(S.active, S.viewports.length - 1);
  setActive(S.active);
  if (S.sync) setupSync();
  prev.forEach((p, i) => { if (p.seriesUID && S.viewports[i]) loadSeriesInto(i, p.seriesUID, p.index); });
  // Si hay estudio y visores vacíos, rellenarlos con las series siguientes.
  const st = S.studies.get(S.currentStudy);
  if (st) {
    const used = new Set(prev.map((p) => p.seriesUID));
    const rest = sortedSeries(st).filter((s) => !used.has(s.uid));
    S.viewports.forEach((v, i) => { if (!prev[i]?.seriesUID && rest.length) loadSeriesInto(i, rest.shift().uid); });
  }
}

function teardownStack() {
  const g = ToolGroupManager.getToolGroup(STACK_GROUP);
  S.viewports.forEach((v) => {
    stopCine(v);
    try { g.removeViewports(RENDERING_ENGINE_ID, v.id); } catch { /* ya quitado */ }
    try { renderingEngine.disableElement(v.id); } catch { /* ya deshabilitado */ }
  });
  destroySync();
}

function setActive(i) {
  S.active = i;
  S.viewports.forEach((v, k) => v.root.classList.toggle('active', k === i));
  updateSlider();
  updateInfo();
  updateCineButton();
  if (tagsWin?.follow()) tagsWin.refresh();
}

function toggleMaximize(i) {
  if (S.mpr) return;
  S.maximized = S.maximized === i ? null : i;
  const grid = $('grid');
  const [cols, rows] = S.layout;
  S.viewports.forEach((v, k) => { v.root.style.display = S.maximized === null || S.maximized === k ? '' : 'none'; });
  grid.style.gridTemplateColumns = S.maximized === null ? `repeat(${cols}, minmax(0, 1fr))` : '1fr';
  grid.style.gridTemplateRows = S.maximized === null ? `repeat(${rows}, minmax(0, 1fr))` : '1fr';
  requestAnimationFrame(() => renderingEngine.resize(true, true));
}

async function loadSeriesInto(i, uid, index = 0) {
  const v = S.viewports[i];
  const [st, se] = findSeries(uid);
  if (!v || !se) return;
  v.seriesUID = uid;
  stopCine(v);
  const hint = v.root.querySelector('.hint');
  hint.textContent = 'Cargando…';
  hint.hidden = false;
  try {
    const ids = await getImageIds(se);
    if (v.seriesUID !== uid) return;
    const vp = renderingEngine.getViewport(v.id);
    await vp.setStack(ids, Math.min(index, ids.length - 1));
    vp.render();
    hint.hidden = true;
  } catch (e) {
    console.error(e);
    hint.textContent = `No se puede mostrar esta serie (${se.modality || '?'}): ${e?.message || e}`;
  }
  v.root.querySelector('.sb').hidden = false;
  if (S.currentStudy === st.uid) renderSeriesMarks();
  if (i === S.active) { updateSlider(); updateInfo(); }
}

function renderSeriesMarks() {
  const shown = new Set(S.viewports.map((v) => v.seriesUID));
  const st = S.studies.get(S.currentStudy);
  if (!st) return;
  const list = sortedSeries(st);
  document.querySelectorAll('#series .thumb').forEach((b, k) => b.classList.toggle('on', shown.has(list[k]?.uid)));
}

const activeVp = () => {
  const v = S.viewports[S.active];
  return v && v.seriesUID ? renderingEngine.getViewport(v.id) : null;
};

// ---------------------------------------------------------------- Superposiciones
function orientLetters(vec) {
  if (!vec) return '';
  const ax = [['R', 'L'], ['A', 'P'], ['I', 'S']];
  return vec.map((c, k) => [Math.abs(c), k, c]).sort((a, b) => b[0] - a[0])
    .filter(([a], n) => a > 0.25 && n < 2).map(([, k, c]) => ax[k][c > 0 ? 1 : 0]).join('');
}

function updateOverlay(i) {
  const v = S.viewports[i];
  if (!v?.seriesUID) return;
  const vp = renderingEngine.getViewport(v.id);
  const imageId = vp?.getCurrentImageId?.();
  if (!imageId) return;
  const [st, se] = findSeries(v.seriesUID);
  const ids = vp.getImageIds();
  const idx = vp.getCurrentImageIdIndex();
  const plane = metaData.get('imagePlaneModule', imageId) || {};
  const { voiRange } = vp.getProperties();
  const W = voiRange ? Math.round(voiRange.upper - voiRange.lower) : '';
  const L = voiRange ? Math.round((voiRange.upper + voiRange.lower) / 2) : '';
  const zoom = Math.round((vp.getZoom?.() || 1) * 100);
  const pos = plane.sliceLocation ?? plane.imagePositionPatient?.[2];
  const ds = dsFor(imageId);
  const thick = ds?.string('x00180050');
  set(v.ov.tl, `${st.patientName.toUpperCase()}\n${st.patientId || ''}\nS${se.number} · ${se.desc || ''}`);
  set(v.ov.tr, `${st.desc || ''}\n${fmtDate(st.date)}\n${st.institution || ''}`);
  set(v.ov.bl, `Img ${idx + 1} / ${ids.length}${pos !== undefined && pos !== null ? `\nPos ${num(pos, 1)} mm` : ''}${thick ? `\nGrosor ${num(thick, 2)} mm` : ''}`);
  set(v.ov.br, `W ${W}  L ${L}\nZoom ${zoom} %\n${plane.columns || ''} × ${plane.rows || ''}`);
  const hasOrient = ds?.elements?.x00200037;
  if (hasOrient) {
    const cam = vp.getCamera();
    const up = cam.viewUp;
    const n = cam.viewPlaneNormal;
    const right = [up[1] * n[2] - up[2] * n[1], up[2] * n[0] - up[0] * n[2], up[0] * n[1] - up[1] * n[0]];
    const neg = (a) => a.map((x) => -x);
    set(v.ov.or, orientLetters(right)); set(v.ov.ol, orientLetters(neg(right)));
    set(v.ov.ot, orientLetters(up)); set(v.ov.ob, orientLetters(neg(up)));
  } else {
    ['ol', 'or', 'ot', 'ob'].forEach((k) => set(v.ov[k], ''));
  }
  const thumb = v.root.querySelector('.sb i');
  const h = Math.max(100 / ids.length, 4);
  thumb.style.height = h + '%';
  thumb.style.top = (ids.length > 1 ? (idx / (ids.length - 1)) * (100 - h) : 0) + '%';
  if (i === S.active) highlightPreset(W, L);
}
function set(el, text) { if (el.textContent !== text) el.textContent = text; }

function highlightPreset(W, L) {
  document.querySelectorAll('#presets .preset').forEach((b) => {
    const p = PRESETS.find(([n]) => n === b.dataset.name)[1];
    b.classList.toggle('on', !!p && p[0] === W && p[1] === L);
  });
}

function updateInfo() {
  const host = $('info');
  const vp = activeVp();
  const imageId = vp?.getCurrentImageId?.();
  if (!imageId) { host.innerHTML = '<span class="muted">Sin imagen</span>'; return; }
  const ds = dsFor(imageId);
  const plane = metaData.get('imagePlaneModule', imageId) || {};
  const s = (t) => ds?.string(t) || '';
  const imager = s('x00181164').split('\\')[0];
  const sp = plane.rowPixelSpacing ? `${num(plane.rowPixelSpacing, 3)} mm` : imager ? `${num(imager, 3)} mm (detector)` : '—';
  const ts = s('x00020010');
  const rows = [
    ['Modalidad', s('x00080060')], ['Matriz', `${plane.columns || ''}×${plane.rows || ''}`], ['Píxel', sp],
    ['Grosor', s('x00180050') ? `${num(s('x00180050'), 2)} mm` : ''], ['kVp / mAs', [s('x00180060'), s('x00181152')].filter(Boolean).join(' / ')],
    ['Bits', s('x00280101') ? `${ds.uint16('x00280101')} / ${ds.uint16('x00280100')}` : ''],
    ['Fotométrica', s('x00280004')], ['Sintaxis', ts.split('.').slice(-2).join('.')],
  ].filter(([, v]) => v);
  host.innerHTML = '';
  rows.forEach(([k, v]) => {
    const d = document.createElement('div');
    d.className = 'kv';
    d.innerHTML = '<span></span><span></span>';
    d.children[0].textContent = k;
    d.children[1].textContent = v;
    if (k === 'Sintaxis') d.children[1].title = ts;
    host.appendChild(d);
  });
}

// ---------------------------------------------------------------- Corte y cine
function updateSlider() {
  const vp = activeVp();
  const sl = $('slice');
  if (!vp || !vp.getImageIds) { sl.max = 1; sl.value = 1; $('sliceVal').textContent = '– / –'; return; }
  const n = vp.getImageIds().length;
  const i = vp.getCurrentImageIdIndex() + 1;
  sl.max = n;
  sl.value = i;
  $('sliceVal').textContent = `${i} / ${n}`;
}
function stopCine(v) {
  if (!S.playing.has(v.id)) return;
  try { cst.utilities.cine.stopClip(v.el); } catch { /* */ }
  S.playing.delete(v.id);
}
function toggleCine() {
  const v = S.viewports[S.active];
  if (!v?.seriesUID) return;
  if (S.playing.has(v.id)) stopCine(v);
  else {
    const fps = Math.max(1, Math.min(60, +$('fps').value || 15));
    cst.utilities.cine.playClip(v.el, { framesPerSecond: fps, loop: true });
    S.playing.add(v.id);
  }
  updateCineButton();
}
function updateCineButton() {
  const v = S.viewports[S.active];
  const on = v && S.playing.has(v.id);
  $('btnCine').innerHTML = icon(on ? 'pause' : 'play', 16);
  $('btnCine').setAttribute('aria-label', on ? 'Pausar cine (Espacio)' : 'Reproducir cine (Espacio)');
}

// ---------------------------------------------------------------- Acciones de imagen
function applyPreset(wl) {
  const vp = activeVp();
  if (!vp) return;
  if (!wl) vp.resetProperties();
  else vp.setProperties({ voiRange: { lower: wl[1] - wl[0] / 2, upper: wl[1] + wl[0] / 2 } });
  vp.render();
}

function doAction(key) {
  if (key === 'tags') return tagsWin.open();
  if (key === 'sync') { S.sync = !S.sync; S.sync ? setupSync() : destroySync(); refreshToolbar(); return; }
  if (key === 'mpr' || key === '3d') { S.mpr ? exitMpr() : enterMpr(key === '3d'); return; }
  if (key === 'erase') {
    annotation.state.removeAllAnnotations();
    renderingEngine.render();
    updateMeasurements();
    return toast('Mediciones borradas');
  }
  const vp = activeVp();
  if (!vp) return;
  if (key === 'inv') vp.setProperties({ invert: !vp.getProperties().invert });
  if (key === 'rot') vp.setViewPresentation({ rotation: ((vp.getViewPresentation().rotation || 0) + 90) % 360 });
  if (key === 'flip') vp.setCamera({ flipHorizontal: !vp.getCamera().flipHorizontal });
  if (key === 'flipv') vp.setCamera({ flipVertical: !vp.getCamera().flipVertical });
  if (key === 'reset') { vp.resetCamera(); vp.resetProperties(); }
  vp.render();
}

function setupSync() {
  destroySync();
  const sl = synchronizers.createImageSliceSynchronizer('syncSlice');
  const voi = synchronizers.createVOISynchronizer('syncVoi', { syncInvertState: true, syncColormap: false });
  S.viewports.forEach((v) => {
    sl.add({ renderingEngineId: RENDERING_ENGINE_ID, viewportId: v.id });
    voi.add({ renderingEngineId: RENDERING_ENGINE_ID, viewportId: v.id });
  });
}
function destroySync() {
  ['syncSlice', 'syncVoi'].forEach((id) => { try { SynchronizerManager.destroySynchronizer(id); } catch { /* */ } });
}

// ---------------------------------------------------------------- Mediciones
function measurementValue(a) {
  const d = a.data || {};
  if (a.metadata.toolName === 'ArrowAnnotate') return [d.text || '(sin texto)', ''];
  const st = d.cachedStats && Object.values(d.cachedStats)[0];
  if (!st) return ['—', ''];
  if (st.length !== undefined && st.width !== undefined) return [`${num(st.length)} × ${num(st.width)} ${st.unit || 'mm'}`, ''];
  if (st.length !== undefined) return [`${num(st.length)} ${st.unit || st.lengthUnits || 'mm'}`, ''];
  if (st.angle !== undefined) return [`${num(st.angle)}°`, ''];
  if (st.mean !== undefined && !Number.isNaN(+st.mean)) {
    return [`${num(st.mean, 0)} ${st.modalityUnit || ''}`.trim(), `Media ${num(st.mean, 1)} · DE ${num(st.stdDev, 1)} · Área ${num(st.area, 2)} ${st.areaUnit || ''} · Mín ${num(st.min, 0)} · Máx ${num(st.max, 0)}`];
  }
  if (st.value !== undefined) return [`${num(st.value, 0)} ${st.modalityUnit || ''}`.trim() || '—', ''];
  return ['—', ''];
}

// Un clic sin arrastrar con una herramienta de medida crea una anotación de
// tamaño cero: se descarta al soltar el ratón.
let mouseDown = false;
function isDegenerate(a) {
  const name = a.metadata?.toolName;
  if (name === 'Probe' || name === 'ArrowAnnotate') return false;
  const pts = a.data?.handles?.points || [];
  if (pts.length < 2) return false;
  return pts.every((p) => Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1], p[2] - pts[0][2]) < 0.5);
}

let measTimer;
function updateMeasurements() {
  clearTimeout(measTimer);
  measTimer = setTimeout(() => {
    if (!mouseDown) {
      const bad = (annotation.state.getAllAnnotations() || []).filter(isDegenerate);
      bad.forEach((a) => annotation.state.removeAnnotation(a.annotationUID));
      if (bad.length) renderingEngine.render();
    }
    const all = (annotation.state.getAllAnnotations() || []).filter((a) => TOOL_LABELS[a.metadata?.toolName]);
    $('measTitle').textContent = `Mediciones (${all.length})`;
    const host = $('meas');
    host.innerHTML = all.length ? '' : '<span class="muted">Sin mediciones</span>';
    const colors = { Length: 'var(--amber)', EllipticalROI: 'var(--green)', RectangleROI: 'var(--green)', PlanarFreehandROI: 'var(--green)', Probe: 'var(--green)' };
    all.forEach((a) => {
      const [val, title] = measurementValue(a);
      const d = document.createElement('div');
      d.className = 'mitem';
      d.innerHTML = '<span class="n"></span><span class="v"></span><button class="x" aria-label="Eliminar medición" title="Eliminar">×</button>';
      d.querySelector('.n').textContent = TOOL_LABELS[a.metadata.toolName];
      const v = d.querySelector('.v');
      v.textContent = val;
      v.title = title;
      v.style.color = colors[a.metadata.toolName] || 'var(--text)';
      d.querySelector('.x').onclick = () => { annotation.state.removeAnnotation(a.annotationUID); renderingEngine.render(); updateMeasurements(); };
      d.onclick = (e) => {
        if (e.target.closest('.x')) return;
        const ref = a.metadata.referencedImageId;
        const vp = activeVp();
        const k = vp?.getImageIds().indexOf(ref);
        if (k >= 0) vp.setImageIdIndex(k);
      };
      host.appendChild(d);
    });
  }, 120);
}

// ---------------------------------------------------------------- Captura
async function snapshot() {
  const v = S.mpr ? null : S.viewports[S.active];
  const root = v ? v.root : document.querySelector('#mprGrid .vp.active') || document.querySelector('#mprGrid .vp');
  const canvas = root?.querySelector('canvas');
  if (!canvas) return toast('No hay imagen que exportar');
  const out = document.createElement('canvas');
  out.width = canvas.width;
  out.height = canvas.height;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(canvas, 0, 0);
  const svg = root.querySelector('svg.svg-layer');
  if (svg) {
    const clone = svg.cloneNode(true);
    const r = svg.getBoundingClientRect();
    clone.setAttribute('width', r.width);
    clone.setAttribute('height', r.height);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' }));
    await new Promise((res) => {
      const img = new Image();
      img.onload = () => { ctx.drawImage(img, 0, 0, out.width, out.height); URL.revokeObjectURL(url); res(); };
      img.onerror = res;
      img.src = url;
    });
  }
  const scale = out.width / canvas.clientWidth;
  ctx.font = `${11 * scale}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#d7dde6';
  ctx.shadowColor = '#000';
  ctx.shadowBlur = 3 * scale;
  root.querySelectorAll('.ov').forEach((o) => {
    const lines = o.textContent.split('\n').filter(Boolean);
    if (!lines.length) return;
    const rr = o.getBoundingClientRect();
    const cr = canvas.getBoundingClientRect();
    const right = o.classList.contains('tr') || o.classList.contains('br') || o.classList.contains('or');
    ctx.textAlign = right ? 'right' : 'left';
    lines.forEach((ln, k) => {
      const x = ((right ? rr.right : rr.left) - cr.left) * scale;
      ctx.fillText(ln, x, (rr.top - cr.top + 13 + k * 16.5) * scale);
    });
  });
  const st = v ? findSeries(v.seriesUID)[0] : null;
  const name = `${(st?.patientName || 'captura').replace(/[^\w-]+/g, '_')}_${Date.now()}.png`;
  const saved = await platform.savePng(out.toDataURL('image/png'), name);
  if (saved) toast('Captura guardada');
}

// ---------------------------------------------------------------- MPR y 3D
const MPR_VIEWS = [
  ['mprAx', 'AXIAL', '#38bdf8', Enums.OrientationAxis.AXIAL],
  ['mprSag', 'SAGITAL', '#f87171', Enums.OrientationAxis.SAGITTAL],
  ['mprCor', 'CORONAL', '#4ade80', Enums.OrientationAxis.CORONAL],
];

async function enterMpr(focus3d) {
  if (cpuOnly) return toast('MPR y 3D necesitan aceleración gráfica (WebGL)');
  const v = S.viewports[S.active];
  const [, se] = v?.seriesUID ? findSeries(v.seriesUID) : [null, null];
  if (!se) return toast('Selecciona primero un visor con una serie');
  const ids = await getImageIds(se);
  if (ids.length < 3) return toast('Para MPR la serie necesita al menos 3 cortes');
  toast('Preparando volumen…', 1500);
  // Los metadatos de todos los cortes deben estar cargados antes de crear el volumen.
  await Promise.all(ids.map((id) => wadouri.dataSetCacheManager.load(wadouri.parseImageId(id).url, wadouri.loadFileRequest, id)));
  ensureMprGroups();
  S.mpr = { seriesUID: se.uid, ids, saved: S.viewports.map((x) => ({ seriesUID: x.seriesUID, index: x.seriesUID ? renderingEngine.getViewport(x.id)?.getCurrentImageIdIndex() : 0 })) };
  teardownStack();
  S.viewports = [];
  $('grid').hidden = true;
  $('cineBar').hidden = true;
  $('mprBar').hidden = false;
  $('mprTitle').textContent = `MPR · S${se.number} ${se.desc || ''}`;
  $('mprTitle').title = $('mprTitle').textContent;
  $('info').innerHTML = '<div class="kv"><span>Serie</span><span></span></div>';
  $('info').querySelector('span:last-child').textContent = `${se.modality} · ${ids.length} cortes`;
  const grid = $('mprGrid');
  grid.hidden = false;
  grid.style.gridTemplateColumns = focus3d ? '1fr' : 'repeat(2, minmax(0, 1fr))';
  grid.style.gridTemplateRows = focus3d ? '1fr' : 'repeat(2, minmax(0, 1fr))';
  grid.innerHTML = '';
  const views = [...MPR_VIEWS.map(([id, label, color, orientation]) => ({ id, label, color, type: Enums.ViewportType.ORTHOGRAPHIC, orientation })),
    { id: 'mpr3d', label: '3D · VRT', color: '#e6e9ef', type: Enums.ViewportType.VOLUME_3D, orientation: Enums.OrientationAxis.CORONAL }];
  const inputs = views.map((w) => {
    const root = document.createElement('div');
    root.className = 'vp';
    root.innerHTML = '<div class="el"></div><span class="label3"></span>';
    root.querySelector('.label3').textContent = w.label;
    root.querySelector('.label3').style.color = w.color;
    if (focus3d && w.id !== 'mpr3d') root.style.display = 'none';
    root.addEventListener('pointerdown', () => grid.querySelectorAll('.vp').forEach((r) => r.classList.toggle('active', r === root)), true);
    root.addEventListener('dblclick', () => {
      const solo = root.dataset.solo !== '1';
      grid.querySelectorAll('.vp').forEach((r) => { r.style.display = !solo || r === root ? '' : 'none'; r.dataset.solo = solo && r === root ? '1' : ''; });
      grid.style.gridTemplateColumns = solo ? '1fr' : 'repeat(2, minmax(0, 1fr))';
      grid.style.gridTemplateRows = solo ? '1fr' : 'repeat(2, minmax(0, 1fr))';
      requestAnimationFrame(() => renderingEngine.resize(true, true));
    });
    grid.appendChild(root);
    const el = root.querySelector('.el');
    el.oncontextmenu = (e) => e.preventDefault();
    return { viewportId: w.id, type: w.type, element: el, defaultOptions: { orientation: w.orientation, background: [0, 0, 0] } };
  });
  inputs.forEach((i) => renderingEngine.enableElement(i));
  const volumeId = `cornerstoneStreamingImageVolume:${se.uid}`;
  S.mpr.volumeId = volumeId;
  try {
    let vol = cache.getVolume(volumeId);
    const apply3d = () => {
      const v3 = renderingEngine.getViewport('mpr3d');
      if (!v3) return;
      v3.setProperties({ preset: $('preset3d').value });
      v3.resetCamera();
      v3.render();
    };
    if (!vol) {
      vol = await volumeLoader.createAndCacheVolume(volumeId, { imageIds: ids });
      vol.load(() => apply3d());
    }
    const mpr = ToolGroupManager.getToolGroup(MPR_GROUP);
    const vr = ToolGroupManager.getToolGroup(VR_GROUP);
    await setVolumesForViewports(renderingEngine, [{ volumeId }], MPR_VIEWS.map(([id]) => id));
    MPR_VIEWS.forEach(([id]) => mpr.addViewport(id, RENDERING_ENGINE_ID));
    activateCrosshairs(true);
    const v3 = renderingEngine.getViewport('mpr3d');
    await v3.setVolumes([{ volumeId }]);
    const preset = { MR: 'MR-Default', PT: 'CT-MIP', NM: 'CT-MIP' }[se.modality] || 'CT-Bone';
    $('preset3d').value = preset;
    v3.setProperties({ preset });
    vr.addViewport('mpr3d', RENDERING_ENGINE_ID);
    setMprMode('normal');
    renderingEngine.render();
  } catch (e) {
    console.error(e);
    toast('No se pudo crear el volumen: ' + (e?.message || e), 5000);
    exitMpr();
    return;
  }
  refreshToolbar();
}

function setMprMode(mode) {
  S.mprMode = mode;
  document.querySelectorAll('#mprModes .tbtn').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  const slab = +$('slab').value;
  MPR_VIEWS.forEach(([id]) => {
    const vp = renderingEngine.getViewport(id);
    if (!vp) return;
    if (mode === 'normal') {
      vp.setBlendMode(Enums.BlendModes.COMPOSITE);
      vp.resetSlabThickness();
    } else {
      vp.setBlendMode(mode === 'mip' ? Enums.BlendModes.MAXIMUM_INTENSITY_BLEND : Enums.BlendModes.MINIMUM_INTENSITY_BLEND);
      vp.setSlabThickness(slab);
    }
    vp.render();
  });
}

function exitMpr() {
  if (!S.mpr) return;
  const saved = S.mpr.saved;
  const mpr = ToolGroupManager.getToolGroup(MPR_GROUP);
  const vr = ToolGroupManager.getToolGroup(VR_GROUP);
  activateCrosshairs(false);
  [...MPR_VIEWS.map(([id]) => id), 'mpr3d'].forEach((id) => {
    try { mpr?.removeViewports(RENDERING_ENGINE_ID, id); } catch { /* */ }
    try { vr?.removeViewports(RENDERING_ENGINE_ID, id); } catch { /* */ }
    try { renderingEngine.disableElement(id); } catch { /* */ }
  });
  S.mpr = null;
  $('mprGrid').hidden = true;
  $('mprGrid').innerHTML = '';
  $('mprBar').hidden = true;
  $('grid').hidden = false;
  $('cineBar').hidden = false;
  S.viewports = [];
  buildGrid(saved);
  refreshToolbar();
}

function buildMprBar() {
  [['normal', 'Normal'], ['mip', 'MIP'], ['minip', 'MinIP']].forEach(([mode, label]) => {
    const b = document.createElement('button');
    b.className = 'tbtn';
    b.dataset.mode = mode;
    b.textContent = label;
    b.style.fontFamily = 'Inter, sans-serif';
    b.onclick = () => setMprMode(mode);
    $('mprModes').appendChild(b);
  });
  const presets = CONSTANTS.VIEWPORT_PRESETS.map((p) => p.name);
  presets.forEach((name) => {
    const o = document.createElement('option');
    o.value = o.textContent = name;
    $('preset3d').appendChild(o);
  });
  $('preset3d').value = 'CT-Bone';
  $('preset3d').onchange = () => {
    const v3 = renderingEngine.getViewport('mpr3d');
    if (v3) { v3.setProperties({ preset: $('preset3d').value }); v3.render(); }
  };
  $('slab').oninput = () => {
    $('slabVal').textContent = `${$('slab').value} mm`;
    if (S.mprMode && S.mprMode !== 'normal') setMprMode(S.mprMode);
  };
  $('btnExitMpr').onclick = exitMpr;
}

// ---------------------------------------------------------------- Etiquetas
const tagsWin = createTagsWindow({
  getCurrent() {
    const v = S.viewports[S.active];
    const vp = activeVp();
    const imageId = vp?.getCurrentImageId?.();
    if (!imageId) return null;
    const [st, se] = findSeries(v.seriesUID);
    const ids = vp.getImageIds();
    const idx = vp.getCurrentImageIdIndex();
    const neighbor = ids[idx > 0 ? idx - 1 : idx + 1];
    return {
      path: S.idToPath.get(baseId(imageId)),
      neighborPath: neighbor ? S.idToPath.get(baseId(neighbor)) : null,
      index: idx, total: ids.length,
      patient: st.patientName, seriesLabel: `S${se.number} ${se.desc || ''}`,
    };
  },
  step(d) {
    const vp = activeVp();
    if (!vp) return;
    const n = vp.getImageIds().length;
    vp.setImageIdIndex(Math.max(0, Math.min(n - 1, vp.getCurrentImageIdIndex() + d)));
  },
  readFile: (p) => platform.readFile(p).then(ensurePart10),
  saveText: (text, name) => platform.saveText(text, name).then((ok) => ok && toast('Guardado')),
  toast,
});

// ---------------------------------------------------------------- PACS
const pacsWin = createPacsWindow({
  toast,
  getCurrentStudyFiles() {
    const v = S.viewports[S.active];
    const uid = v?.seriesUID ? findSeries(v.seriesUID)[0]?.uid : S.currentStudy;
    const st = S.studies.get(uid);
    if (!st) return null;
    const files = [...st.series.values()].flatMap((se) => se.instances.map((i) => i.path));
    return { label: `${st.patientName} · ${st.desc || fmtDate(st.date)}`, files };
  },
});

// ---------------------------------------------------------------- Teclado y arrastre
function onKey(e) {
  if (document.querySelector('dialog[open]')) return;
  if (e.target.matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'o') { e.preventDefault(); openDialog(e.shiftKey ? 'folder' : 'files'); }
    if (k === 's') { e.preventDefault(); snapshot(); }
    if (k === 't') { e.preventDefault(); tagsWin.open(); }
    if (k === 'p') { e.preventDefault(); pacsWin.open(); }
    return;
  }
  const map = { w: 'wl', p: 'pan', z: 'zoom', s: 'scroll', m: 'mag', l: 'len', a: 'ang', e: 'ell', r: 'rect', f: 'free', o: 'probe', t: 'arrow', i: 'inv', h: 'flip', v: 'flipv' };
  if (map[k]) return onTool(map[k]);
  if (e.key === 'Home' || e.key === 'Escape') return doAction('reset');
  if (e.key === ' ') { e.preventDefault(); return toggleCine(); }
  if (/^[1-8]$/.test(e.key)) return applyPreset(PRESETS[+e.key - 1][1]);
  const vp = activeVp();
  if (vp && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(e.key)) {
    e.preventDefault();
    const d = { ArrowUp: -1, ArrowDown: 1, PageUp: -10, PageDown: 10 }[e.key];
    const n = vp.getImageIds().length;
    vp.setImageIdIndex(Math.max(0, Math.min(n - 1, vp.getCurrentImageIdIndex() + d)));
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const n = S.viewports.length;
    setActive((S.active + (e.key === 'ArrowLeft' ? n - 1 : 1)) % n);
  }
}

function setupDrop() {
  // Arrastres internos (miniatura → visor) llevan 'text/x-series'; todo lo
  // demás que llegue de fuera se trata como archivos. No se exige el tipo
  // 'Files' porque en Linux/Wayland a veces solo llega 'text/uri-list'.
  const external = (e) => {
    const t = [...(e.dataTransfer?.types || [])];
    if (e.type === 'drop' || e.type === 'dragenter') console.info(`[arrastre] ${e.type}: tipos =`, t.join(', ') || '(ninguno)');
    return !t.includes('text/x-series');
  };
  let depth = 0;
  const hide = () => { depth = 0; $('dropOverlay').hidden = true; };
  window.addEventListener('dragenter', (e) => {
    if (!external(e)) return;
    e.preventDefault();
    depth++;
    $('dropOverlay').hidden = false;
  });
  window.addEventListener('dragleave', (e) => { if (external(e) && --depth <= 0) hide(); });
  window.addEventListener('dragover', (e) => {
    if (!external(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('drop', async (e) => {
    if (!external(e)) return;
    e.preventDefault();
    hide();
    // La plataforma lee dataTransfer en el acto (antes de cualquier await).
    const pending = platform.scanDrop(e.dataTransfer);
    try {
      if (pending) {
        toast('Leyendo archivos…', 20000);
        return handleScan(await pending);
      }
      toast('No se ha podido leer lo que has soltado');
    } catch (err) {
      console.error(err);
      toast('No se ha podido abrir: ' + (err?.message || err), 5000);
    }
  });
}

// ---------------------------------------------------------------- Arranque
async function main() {
  applyTheme(getThemeMode());
  await initCornerstone({ askText });
  registerFixes();
  buildToolbar();
  buildMprBar();
  applyTheme(getThemeMode());
  // Disposición inicial según el tamaño de pantalla (iPhone 1×1, iPad vertical 1×2)
  if (window.innerWidth <= 760) S.layout = [1, 1];
  else if (window.innerWidth <= 1100) S.layout = [1, 2];
  buildGrid();
  refreshToolbar();
  $('btnLeft').onclick = () => setDrawer('left', !document.body.classList.contains('show-left'));
  $('btnRight').onclick = () => setDrawer('right', !document.body.classList.contains('show-right'));
  $('scrim').onclick = () => { setDrawer('left', false); setDrawer('right', false); };

  $('btnOpen').onclick = (e) => openDialog(e.shiftKey ? 'folder' : 'files');
  $('btnExport').onclick = snapshot;
  $('btnTags2').onclick = () => tagsWin.open();
  $('btnPacs').onclick = () => pacsWin.open();
  $('btnCine').onclick = toggleCine;
  $('search').oninput = renderStudies;
  $('slice').oninput = () => {
    const vp = activeVp();
    if (vp) vp.setImageIdIndex(+$('slice').value - 1);
  };
  $('fps').onchange = () => {
    const v = S.viewports[S.active];
    if (v && S.playing.has(v.id)) { stopCine(v); toggleCine(); }
  };
  window.addEventListener('keydown', onKey);
  setupDrop();

  const ro = new ResizeObserver(() => requestAnimationFrame(() => renderingEngine.resize(true, true)));
  ro.observe($('grid'));
  ro.observe($('mprGrid'));

  const AE = cst.Enums.Events;
  [AE.ANNOTATION_MODIFIED, AE.ANNOTATION_REMOVED].forEach((ev) => eventTarget.addEventListener(ev, updateMeasurements));
  eventTarget.addEventListener(AE.ANNOTATION_COMPLETED, updateMeasurements);
  window.addEventListener('pointerdown', () => { mouseDown = true; }, true);
  window.addEventListener('pointerup', () => { mouseDown = false; setTimeout(updateMeasurements, 30); }, true);

  platform.on('menu', (cmd) => {
    if (cmd === 'open-files') openDialog('files');
    if (cmd === 'open-folder') openDialog('folder');
    if (cmd === 'snapshot') snapshot();
    if (cmd === 'tags') tagsWin.open();
    if (cmd === 'pacs') pacsWin.open();
    if (cmd === 'shortcuts') toast('W ventana · P mover · Z zoom · S cortes · L longitud · A ángulo · E elipse · R rectángulo · I invertir · Espacio cine · 1–8 presets', 8000);
  });
  platform.on('scan-progress', ({ done, total }) => { $('progress').style.width = `${(done / total) * 100}%`; if (done === total) setTimeout(() => { $('progress').style.width = '0'; }, 400); });
  platform.on('studies-loaded', handleScan);
  platform.on('scan-status', (t) => toast(t, 20000));

  // Gancho para pruebas automáticas.
  window.__visor = {
    async testLoad(path) {
      const id = await fileImageId(path);
      const ds = dsFor(id) || (await wadouri.dataSetCacheManager.load(wadouri.parseImageId(id).url, wadouri.loadFileRequest, id));
      const frames = parseInt(ds.string('x00280008') || '1', 10) || 1;
      const out = { frames, ts: ds.string('x00020010'), pi: ds.string('x00280004') };
      const img = await imageLoader.loadAndCacheImage(frames > 1 ? `${id}?frame=${frames}` : id);
      Object.assign(out, { rows: img.rows, cols: img.columns, color: img.color, min: img.minPixelValue, max: img.maxPixelValue });
      return out;
    },
    platform, pacsWin, S, handleScan, loadSeriesInto, onTool, doAction, setLayout, enterMpr, exitMpr, renderingEngine: () => renderingEngine, tagsWin };
}

main().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<div class="toast">Error al iniciar: ${String(e?.message || e)}</div>`);
});
