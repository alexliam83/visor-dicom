// Ventana de etiquetas DICOM: lee el archivo completo con dicom-parser y
// muestra todas las etiquetas (secuencias anidadas, privadas, cambios entre imágenes).
import dicomParser from 'dicom-parser';
import dcmjs from 'dcmjs';

const DICT = dcmjs.data.DicomMetaDictionary.dictionary;
const $ = (id) => document.getElementById(id);

const CATS = [
  ['all', 'Todas'], ['patient', 'Paciente'], ['study', 'Estudio'], ['series', 'Serie'],
  ['equip', 'Equipo'], ['image', 'Imagen'], ['meta', 'Meta'],
];
const STUDY = new Set(['00080020', '00080030', '00080050', '00080090', '00081030', '00081032', '0020000D', '00200010', '00321060']);
const SERIES = new Set(['00080021', '00080031', '00080060', '0008103E', '0020000E', '00200011', '00185100', '00080064']);
const EQUIP = new Set(['00080070', '00080080', '00080081', '00081010', '00081040', '00081090', '00181000', '00181020']);

function category(tag) {
  const g = tag.slice(0, 4);
  if (g === '0002') return 'meta';
  if (g === '0010') return 'patient';
  if (STUDY.has(tag) || g === '0032' || g === '0040') return 'study';
  if (SERIES.has(tag)) return 'series';
  if (EQUIP.has(tag) || g === '0018') return 'equip';
  if (g === '0028' || g === '0020' || g === '7FE0' || g === '0008' || g === '0054') return 'image';
  return 'other';
}

const isPrivate = (tag) => parseInt(tag.slice(0, 4), 16) % 2 === 1;
const fmtTag = (t) => `(${t.slice(0, 4)},${t.slice(4)})`;

function nameOf(tag, creators) {
  const d = DICT[fmtTag(tag)];
  if (d) return { name: d.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2'), vr: d.vr };
  if (isPrivate(tag)) {
    const el = parseInt(tag.slice(4), 16);
    if (el >= 0x10 && el <= 0xff) return { name: 'Creador privado', vr: 'LO' };
    const block = (el >> 8).toString(16).padStart(2, '0').toUpperCase();
    const creator = creators[tag.slice(0, 4) + '00' + block];
    return { name: `Privada${creator ? ' [' + creator + ']' : ''}`, vr: '' };
  }
  if (tag.endsWith('0000')) return { name: 'Longitud del grupo', vr: 'UL' };
  return { name: 'Desconocida', vr: '' };
}

const TEXT_VR = new Set(['AE', 'AS', 'CS', 'DA', 'DS', 'DT', 'IS', 'LO', 'LT', 'PN', 'SH', 'ST', 'TM', 'UC', 'UI', 'UR', 'UT']);

function readValue(ds, el, vr) {
  const tag = 'x' + el.tag.slice(1);
  const n = el.length;
  if (el.tag === 'x7fe00010') return `<datos de imagen · ${fmtBytes(n)}>`;
  if (el.fragments) return `<datos encapsulados · ${el.fragments.length} fragmentos>`;
  try {
    const many = (fn, size) => {
      const out = [];
      const count = Math.min(n / size, 16);
      for (let i = 0; i < count; i++) out.push(fn(i));
      return out.join('\\') + (n / size > 16 ? '\\…' : '');
    };
    switch (vr) {
      case 'US': return many((i) => ds.uint16(tag, i), 2);
      case 'SS': return many((i) => ds.int16(tag, i), 2);
      case 'UL': return many((i) => ds.uint32(tag, i), 4);
      case 'SL': return many((i) => ds.int32(tag, i), 4);
      case 'FL': return many((i) => +ds.float(tag, i).toFixed(6), 4);
      case 'FD': return many((i) => +ds.double(tag, i).toFixed(6), 8);
      case 'AT': return many((i) => {
        const g = ds.uint16(tag, i * 2).toString(16).padStart(4, '0');
        const e = ds.uint16(tag, i * 2 + 1).toString(16).padStart(4, '0');
        return `(${g},${e})`.toUpperCase();
      }, 4);
      case 'OB': case 'OW': case 'OF': case 'OD': case 'OL': case 'UN': case 'OV':
        if (n > 64) return `<binario · ${fmtBytes(n)}>`;
        return Array.from(ds.byteArray.subarray(el.dataOffset, el.dataOffset + n)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
      default: {
        const s = ds.string(tag);
        if (s === undefined) return '';
        // Valores privados sin VR conocido: si no parece texto, mostrar hex.
        if (!TEXT_VR.has(vr) && /[\x00-\x08\x0e-\x1f]/.test(s)) {
          const b = ds.byteArray.subarray(el.dataOffset, el.dataOffset + Math.min(n, 32));
          return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(' ') + (n > 32 ? ' …' : '');
        }
        return s.length > 400 ? s.slice(0, 400) + '…' : s;
      }
    }
  } catch {
    return '';
  }
}

export function fmtBytes(n) {
  if (n > 1048576) return (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
  if (n > 1024) return Math.round(n / 1024) + ' KB';
  return n + ' B';
}

let rowSeq = 0;
function walk(ds, depth, out, parentPath) {
  const creators = {};
  for (const k of Object.keys(ds.elements)) {
    const t = k.slice(1).toUpperCase();
    const el = parseInt(t.slice(4), 16);
    if (isPrivate(t) && el >= 0x10 && el <= 0xff) creators[t] = ds.string(k);
  }
  const keys = Object.keys(ds.elements).sort();
  for (const k of keys) {
    const el = ds.elements[k];
    const tag = k.slice(1).toUpperCase();
    const info = nameOf(tag, creators);
    const vr = el.vr || info.vr || (el.items ? 'SQ' : '');
    const path = parentPath + '/' + tag;
    const row = {
      id: ++rowSeq, path, tag, depth, name: info.name, vr, len: el.length === 0xffffffff ? 'indef.' : el.length,
      cat: category(tag), priv: isPrivate(tag), children: null, value: '',
    };
    if (el.items) {
      row.vr = 'SQ';
      row.value = `${el.items.length} elemento${el.items.length === 1 ? '' : 's'}`;
      row.children = [];
      el.items.forEach((it, i) => {
        const itemRow = { id: ++rowSeq, path: path + '/' + i, tag: 'FFFEE000', depth: depth + 1, name: `Elemento #${i + 1}`, vr: '', len: it.length === 0xffffffff ? 'indef.' : it.length, cat: row.cat, priv: row.priv, children: [], value: '' };
        if (it.dataSet) walk(it.dataSet, depth + 2, itemRow.children, itemRow.path);
        row.children.push(itemRow);
      });
    } else {
      row.value = readValue(ds, el, vr);
    }
    out.push(row);
  }
  return out;
}

const TS_NAMES = {
  '1.2.840.10008.1.2': 'Implícita little endian',
  '1.2.840.10008.1.2.1': 'Explícita little endian',
  '1.2.840.10008.1.2.2': 'Explícita big endian',
  '1.2.840.10008.1.2.1.99': 'Deflate',
  '1.2.840.10008.1.2.4.50': 'JPEG base',
  '1.2.840.10008.1.2.4.51': 'JPEG extendido',
  '1.2.840.10008.1.2.4.57': 'JPEG sin pérdida',
  '1.2.840.10008.1.2.4.70': 'JPEG sin pérdida SV1',
  '1.2.840.10008.1.2.4.80': 'JPEG-LS sin pérdida',
  '1.2.840.10008.1.2.4.81': 'JPEG-LS casi sin pérdida',
  '1.2.840.10008.1.2.4.90': 'JPEG 2000 sin pérdida',
  '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  '1.2.840.10008.1.2.4.201': 'HTJ2K sin pérdida',
  '1.2.840.10008.1.2.4.203': 'HTJ2K',
  '1.2.840.10008.1.2.5': 'RLE',
};

function flatten(rows, out = []) {
  for (const r of rows) {
    out.push(r);
    if (r.children) flatten(r.children, out);
  }
  return out;
}

export function createTagsWindow({ getCurrent, step, readFile, saveText, toast }) {
  const dlg = $('tagsDialog');
  const state = { cat: 'all', q: '', open: new Set(), sel: null, rows: [], prevValues: null, cur: null };

  async function parse(path) {
    const buf = await readFile(path);
    const ds = dicomParser.parseDicom(new Uint8Array(buf));
    return { ds, size: buf.byteLength };
  }

  async function load() {
    const cur = getCurrent();
    state.cur = cur;
    if (!cur) {
      $('tagsSub').textContent = 'No hay ninguna imagen en el visor activo';
      $('tagsBody').innerHTML = '';
      state.rows = [];
      render();
      return;
    }
    try {
      const { ds, size } = await parse(cur.path);
      rowSeq = 0;
      state.rows = walk(ds, 0, [], '');
      const ts = ds.string('x00020010') || '';
      $('tagsTs').textContent = ts ? `${ts}${TS_NAMES[ts] ? ' (' + TS_NAMES[ts] + ')' : ''}` : '—';
      $('tagsFile').textContent = `${cur.path.split(/[\\/]/).pop()} · ${fmtBytes(size)}`;
      $('tagsFile').title = cur.path;
      $('tagsSub').textContent = `${cur.patient} · ${cur.seriesLabel}`;
      $('tagsImg').textContent = `Imagen ${cur.index + 1} / ${cur.total}`;
      // Valores de la imagen vecina para resaltar lo que cambia entre cortes.
      state.prevValues = null;
      if ($('tagsDiff').checked && cur.neighborPath && cur.neighborPath !== cur.path) {
        try {
          const n = await parse(cur.neighborPath);
          const m = new Map();
          walk(n.ds, 0, [], '').forEach((r) => { if (!r.children) m.set(r.path, r.value); });
          state.prevValues = m;
        } catch { /* sin comparación */ }
      }
    } catch (e) {
      state.rows = [];
      $('tagsSub').textContent = 'No se pudo leer el archivo: ' + e.message;
    }
    render();
  }

  function matches(r, q) {
    if (!q) return true;
    const qq = q.replace(/[(),\s]/g, '');
    return (r.name + ' ' + r.value).toLowerCase().includes(q) || r.tag.toLowerCase().includes(qq);
  }

  function visible() {
    const q = state.q.trim().toLowerCase();
    const priv = $('tagsPriv').checked;
    const out = [];
    const anyMatch = (r) => matches(r, q) || (r.children || []).some(anyMatch);
    const push = (r) => {
      out.push(r);
      if (r.children && (state.open.has(r.path) || q)) r.children.forEach((c) => { if (!q || anyMatch(c)) push(c); });
    };
    state.rows.forEach((r) => {
      if (!priv && r.priv) return;
      if (state.cat !== 'all' && r.cat !== state.cat) return;
      if (!anyMatch(r)) return;
      push(r);
    });
    return out;
  }

  function render() {
    const priv = $('tagsPriv').checked;
    const base = state.rows.filter((r) => priv || !r.priv);
    $('tagsCats').innerHTML = '';
    CATS.forEach(([id, label]) => {
      const n = base.filter((r) => id === 'all' || r.cat === id).length;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (state.cat === id ? ' on' : '');
      b.setAttribute('aria-pressed', state.cat === id);
      b.innerHTML = `${label}<i>${n}</i>`;
      b.onclick = () => { state.cat = id; render(); };
      $('tagsCats').appendChild(b);
    });
    const rows = visible();
    const diff = $('tagsDiff').checked && state.prevValues;
    const frag = document.createDocumentFragment();
    rows.forEach((r) => {
      const tr = document.createElement('tr');
      if (state.sel === r.path) tr.className = 'sel';
      tr.onclick = () => { state.sel = r.path; render(); };
      const tdT = document.createElement('td');
      tdT.className = 't' + (r.priv ? ' p' : '');
      tdT.style.paddingLeft = 10 + r.depth * 18 + 'px';
      if (r.children) {
        const open = state.open.has(r.path) || !!state.q.trim();
        const t = document.createElement('button');
        t.type = 'button';
        t.className = 'tog';
        t.setAttribute('aria-expanded', open);
        t.setAttribute('aria-label', (open ? 'Contraer ' : 'Expandir ') + r.name);
        t.textContent = open ? '▾' : '▸';
        t.onclick = (e) => { e.stopPropagation(); state.open.has(r.path) ? state.open.delete(r.path) : state.open.add(r.path); render(); };
        tdT.appendChild(t);
      }
      tdT.appendChild(document.createTextNode(r.tag === 'FFFEE000' ? '(FFFE,E000)' : fmtTag(r.tag)));
      const td = (cls, text) => { const c = document.createElement('td'); c.className = cls; c.textContent = text; return c; };
      tr.append(tdT, td('', r.name), td('vr', r.vr), td('len', String(r.len)));
      const v = td('val', r.value);
      if (diff && !r.children && state.prevValues.has(r.path) && state.prevValues.get(r.path) !== r.value && r.tag !== '7FE00010') {
        const s = document.createElement('span');
        s.className = 'chg';
        s.textContent = 'cambia';
        v.appendChild(s);
      }
      tr.appendChild(v);
      frag.appendChild(tr);
    });
    $('tagsBody').replaceChildren(frag);
    $('tagsCount').textContent = `${rows.length} de ${flatten(base).length} etiquetas`;
  }

  function asText() {
    const lines = [];
    flatten(state.rows).forEach((r) => {
      lines.push(`${'  '.repeat(r.depth)}${r.tag === 'FFFEE000' ? '(FFFE,E000)' : fmtTag(r.tag)}\t${r.name}\t${r.vr}\t${r.len}\t${r.value}`);
    });
    return lines.join('\n');
  }
  function asJson() {
    const conv = (rows) => rows.map((r) => {
      const o = { tag: fmtTag(r.tag), name: r.name, vr: r.vr, length: r.len };
      if (r.children) o.items = r.children.map((it) => conv(it.children));
      else o.value = r.value;
      return o;
    });
    return JSON.stringify(conv(state.rows), null, 2);
  }

  $('tagsQ').addEventListener('input', (e) => { state.q = e.target.value; render(); });
  $('tagsPriv').addEventListener('change', render);
  $('tagsDiff').addEventListener('change', load);
  $('tagsClose').onclick = () => dlg.close();
  $('tagsPrev').onclick = () => { step(-1); load(); };
  $('tagsNext').onclick = () => { step(1); load(); };
  $('tagsCopy').onclick = () => {
    const r = flatten(state.rows).find((x) => x.path === state.sel);
    if (!r) return toast('Selecciona una fila primero');
    navigator.clipboard.writeText(`${fmtTag(r.tag)} ${r.name}: ${r.value}`).then(() => toast('Copiado al portapapeles'));
  };
  const base = () => (state.cur ? state.cur.path.split(/[\\/]/).pop().replace(/\.[^.]*$/, '') : 'etiquetas');
  $('tagsTxt').onclick = () => saveText(asText(), base() + '_etiquetas.txt');
  $('tagsJson').onclick = () => saveText(asJson(), base() + '_etiquetas.json');

  return {
    open() { if (!dlg.open) dlg.showModal(); load(); },
    isOpen: () => dlg.open,
    follow: () => dlg.open && $('tagsFollow').checked,
    refresh: load,
  };
}
