// Lectura de la cabecera DICOM de un archivo (sin píxeles), común a Electron,
// web e iOS. No depende de Node ni del navegador.
import dicomParser from 'dicom-parser';

export const HEADER_BYTES = 512 * 1024;

const str = (ds, tag) => { try { return (ds.string(tag) || '').trim(); } catch { return ''; } };

// Hash determinista (cyrb53) para generar UIDs 2.25.* cuando faltan.
function hash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (BigInt(h2 >>> 0) << 32n | BigInt(h1 >>> 0)).toString();
}
const uid = (t) => '2.25.' + hash(t);

export const isDicm = (b) => b.length > 132 && b[128] === 0x44 && b[129] === 0x49 && b[130] === 0x43 && b[131] === 0x4d;
export const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/**
 * @param bytes  primeros bytes del archivo (hasta HEADER_BYTES)
 * @param ref    referencia del archivo (ruta en Electron, id en web)
 * @param opts   { size: tamaño total, dirKey: carpeta para agrupar, readAll: () => Promise<Uint8Array> }
 * @returns cabecera o null si no es una imagen DICOM
 */
export async function parseHeader(bytes, ref, { size = bytes.length, dirKey = '', readAll } = {}) {
  if (bytes.length < 16) return null;
  const dicm = isDicm(bytes);
  if (!dicm) {
    // DICOM "crudo" / ACR-NEMA: debe empezar por una etiqueta de grupo par razonable
    const g = bytes[0] | (bytes[1] << 8);
    if (g === 0 || g > 0x7fe0 || g % 2) return null;
  }
  const opts = dicm ? { untilTag: 'x7fe00010' } : { untilTag: 'x7fe00010', TransferSyntaxUID: '1.2.840.10008.1.2' };
  let ds;
  try {
    try {
      ds = dicomParser.parseDicom(bytes, opts);
    } catch (e) {
      if (bytes.length >= size || !readAll) return null;
      ds = dicomParser.parseDicom(await readAll(), opts);
    }
  } catch {
    return null;
  }
  if (ds.elements.x00041200 || ds.elements.x00041220) return null; // DICOMDIR
  if (!ds.elements.x00280010 && !ds.elements.x00080018) return null; // ni imagen ni SOP
  const sop = str(ds, 'x00080018') || uid('sop:' + ref);
  const study = str(ds, 'x0020000d') || uid('study:' + dirKey);
  const series = str(ds, 'x0020000e') || uid(`series:${dirKey}:${str(ds, 'x00200011')}:${str(ds, 'x00080060')}`);
  return {
    path: ref,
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
    seriesNumber: parseInt(str(ds, 'x00200011'), 10) || 0,
    seriesDescription: str(ds, 'x0008103e'),
    instanceNumber: parseInt(str(ds, 'x00200013'), 10) || 0,
    numberOfFrames: parseInt(str(ds, 'x00280008'), 10) || 1,
    sliceLocation: parseFloat(str(ds, 'x00201041')),
  };
}
