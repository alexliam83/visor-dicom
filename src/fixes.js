// Correcciones para archivos DICOM reales que el cargador de Cornerstone no
// resuelve por sí solo.
import { metaData } from '@cornerstonejs/core';
import { wadouri } from '@cornerstonejs/dicom-image-loader';

const dsFor = (imageId) => {
  try { return wadouri.dataSetCacheManager.get(wadouri.parseImageId(imageId).url); } catch { return null; }
};

// --- Paletas de color segmentadas (PS3.3 C.7.9.2), p. ej. ecógrafos ALOKA ---
function words(ds, tag) {
  const el = ds.elements[tag];
  if (!el) return null;
  const n = el.length / 2;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = ds.uint16(tag, i);
  return out;
}

export function expandSegmentedLut(data, numEntries) {
  const out = [];
  const run = (start, end, maxSegments = Infinity) => {
    let i = start;
    let segs = 0;
    while (i < end && segs < maxSegments && out.length < numEntries) {
      const op = data[i];
      const n = data[i + 1];
      if (op === 0) { // discreto
        for (let k = 0; k < n; k++) out.push(data[i + 2 + k]);
        i += 2 + n;
      } else if (op === 1) { // lineal desde el último valor
        const y0 = out.length ? out[out.length - 1] : 0;
        const y1 = data[i + 2];
        for (let k = 1; k <= n; k++) out.push(Math.round(y0 + ((y1 - y0) * k) / n));
        i += 3;
      } else if (op === 2) { // indirecto: repite n segmentos desde un desplazamiento
        const offset = data[i + 2] | (data[i + 3] << 16);
        if (offset < i) run(offset, end, n);
        i += 4;
      } else break;
      segs++;
    }
  };
  run(0, data.length);
  while (out.length < numEntries) out.push(out.length ? out[out.length - 1] : 0);
  return out.slice(0, numEntries);
}

function segmentedPaletteProvider(type, imageId) {
  if (type !== 'imagePixelModule') return undefined;
  const ds = dsFor(imageId);
  if (!ds || !ds.elements.x00281221 || ds.elements.x00281201) return undefined;
  if ((ds.string('x00280004') || '').trim() !== 'PALETTE COLOR') return undefined;
  const desc = (tag) => [ds.uint16(tag, 0), ds.int16(tag, 1), ds.uint16(tag, 2)];
  const rd = desc('x00281101');
  const gd = desc('x00281102');
  const bd = desc('x00281103');
  [rd, gd, bd].forEach((d) => { if (d[0] === 0) d[0] = 65536; });
  const pr = ds.uint16('x00280103');
  return {
    samplesPerPixel: ds.uint16('x00280002'),
    photometricInterpretation: 'PALETTE COLOR',
    rows: ds.uint16('x00280010'),
    columns: ds.uint16('x00280011'),
    bitsAllocated: ds.uint16('x00280100'),
    bitsStored: ds.uint16('x00280101'),
    highBit: ds.uint16('x00280102'),
    pixelRepresentation: pr,
    planarConfiguration: ds.uint16('x00280006'),
    pixelAspectRatio: ds.string('x00280034'),
    smallestPixelValue: pr === 0 ? ds.uint16('x00280106') : ds.int16('x00280106'),
    largestPixelValue: pr === 0 ? ds.uint16('x00280107') : ds.int16('x00280107'),
    redPaletteColorLookupTableDescriptor: rd,
    greenPaletteColorLookupTableDescriptor: gd,
    bluePaletteColorLookupTableDescriptor: bd,
    redPaletteColorLookupTableData: expandSegmentedLut(words(ds, 'x00281221'), rd[0]),
    greenPaletteColorLookupTableData: expandSegmentedLut(words(ds, 'x00281222'), gd[0]),
    bluePaletteColorLookupTableData: expandSegmentedLut(words(ds, 'x00281223'), bd[0]),
  };
}

export function registerFixes() {
  metaData.addProvider(segmentedPaletteProvider, 10000);
}

// --- Archivos sin preámbulo ni cabecera DICM (ACR-NEMA / DICOM "crudo") ---
// Se les antepone una cabecera Part 10 mínima con sintaxis implícita little
// endian para que dicom-parser los pueda leer.
export function ensurePart10(buf) {
  const u8 = new Uint8Array(buf);
  if (u8.length > 132 && u8[128] === 0x44 && u8[129] === 0x49 && u8[130] === 0x43 && u8[131] === 0x4d) return buf;
  // Debe empezar con una etiqueta de grupo par razonable (0008, 0002…)
  const group = u8[0] | (u8[1] << 8);
  if (u8.length < 8 || group === 0 || group > 0x7fe0 || group % 2 === 1) return buf;
  const enc = new TextEncoder();
  const el = (g, e, vr, val) => {
    let v = typeof val === 'string' ? enc.encode(val) : val;
    if (v.length % 2) v = Uint8Array.from([...v, vr === 'UI' ? 0 : 0x20]);
    const h = new Uint8Array(8);
    const dv = new DataView(h.buffer);
    dv.setUint16(0, g, true); dv.setUint16(2, e, true);
    h[4] = vr.charCodeAt(0); h[5] = vr.charCodeAt(1);
    dv.setUint16(6, v.length, true);
    return [h, v];
  };
  const parts = [
    ...el(0x0002, 0x0010, 'UI', '1.2.840.10008.1.2'),
  ];
  const metaLen = parts.reduce((n, p) => n + p.length, 0);
  const lenEl = new Uint8Array(12);
  const dv = new DataView(lenEl.buffer);
  dv.setUint16(0, 0x0002, true); dv.setUint16(2, 0x0000, true);
  lenEl[4] = 0x55; lenEl[5] = 0x4c; dv.setUint16(6, 4, true); dv.setUint32(8, metaLen, true);
  const pre = new Uint8Array(132);
  pre.set(enc.encode('DICM'), 128);
  const total = new Uint8Array(132 + 12 + metaLen + u8.length);
  let o = 0;
  for (const p of [pre, lenEl, ...parts, u8]) { total.set(p, o); o += p.length; }
  return total.buffer;
}
