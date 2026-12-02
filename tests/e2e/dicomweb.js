// Prueba del cliente DICOMweb contra un Orthanc local (usuario visor / clave).
const { _electron: electron } = require('playwright');
const fs = require('fs');
const APP = '/home/user/visor-dicom';
const OUT = process.argv[2];
const REMOTE = process.argv[3]; // opcional: URL DICOMweb pública
(async () => {
  fs.rmSync(require('os').homedir() + '/.config/Visor DICOM/dicomweb.json', { force: true });
  fs.rmSync(require('os').homedir() + '/.config/Visor DICOM/cache', { recursive: true, force: true });
  const extra = process.env.HTTPS_PROXY ? [`--proxy-server=${process.env.HTTPS_PROXY.replace(/^https?:\/\//, '').replace(/.*@/, '')}`, '--ignore-certificate-errors'] : [];
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', ...extra, APP], cwd: APP });
  const win = await app.firstWindow();
  const errs = [];
  win.on('pageerror', (e) => errs.push(e.message));
  await win.waitForTimeout(3000);
  const toast = () => win.evaluate(() => document.getElementById('toast').textContent);
  const rows = () => win.evaluate(() => [...document.querySelectorAll('#pacsBody tr')].map((tr) => [...tr.children].slice(1, 6).map((td) => td.textContent).join(' | ')));
  const search = async (fields) => {
    await win.evaluate((fields) => {
      const f = document.getElementById('pacsSearch').elements;
      ['patientName', 'patientId', 'accession', 'description', 'modality', 'dateFrom', 'dateTo'].forEach((k) => { f[k].value = fields[k] || ''; });
      document.getElementById('pacsSearch').requestSubmit();
    }, fields);
    await win.waitForFunction(() => document.getElementById('pacsEmpty').textContent !== 'Buscando…' || document.querySelector('#pacsBody tr'), null, { timeout: 60000 });
    await win.waitForTimeout(300);
    return rows();
  };
  const addServer = async (srv) => {
    await win.evaluate(() => document.getElementById('pacsNew').click());
    const f = win.locator('#pacsForm');
    await f.locator('[name=name]').fill(srv.name);
    await f.locator('[name=url]').fill(srv.url);
    await f.locator('[name=auth]').selectOption(srv.auth || 'none');
    if (srv.user) { await f.locator('[name=user]').fill(srv.user); await f.locator('[name=password]').fill(srv.password); }
    await f.locator('[type=submit]').click();
    await win.waitForTimeout(800);
  };

  await win.keyboard.press('Control+p');
  await win.waitForTimeout(800);
  await addServer({ name: 'Orthanc local', url: 'http://localhost:8042/dicom-web', auth: 'basic', user: 'visor', password: 'clave' });
  await win.screenshot({ path: OUT + '/dw-1-servidor.png' });
  const cfg = fs.readFileSync(require('os').homedir() + '/.config/Visor DICOM/dicomweb.json', 'utf8');
  console.log('contraseña en claro en la configuración:', cfg.includes('clave'));
  await win.click('#pacsTest');
  await win.waitForTimeout(1500);
  console.log('probar conexión ->', await toast());

  let r = await search({});
  console.log('todos ->', r.length, 'estudios'); r.forEach((x) => console.log('   ', x));
  await win.screenshot({ path: OUT + '/dw-2-busqueda.png' });
  console.log('paciente "acrin" ->', (await search({ patientName: 'acrin' })).length);
  console.log('modalidad CT ->', (await search({ modality: 'CT' })).length);
  console.log('fechas 2009-2011 ->', (await search({ dateFrom: '2009-01-01', dateTo: '2011-12-31' })).length);

  // Descargar y abrir el TC de LIDC
  await search({ patientId: 'LIDC' });
  const t0 = Date.now();
  await win.dblclick('#pacsBody tr');
  await win.waitForFunction(() => /Abierto/.test(document.querySelector('#pacsBody .stcell')?.textContent || ''), null, { timeout: 120000 });
  console.log('descarga LIDC en', Date.now() - t0, 'ms ->', await win.evaluate(() => document.querySelector('#pacsBody .stcell').textContent));
  await win.screenshot({ path: OUT + '/dw-3-descarga.png' });
  await win.click('#pacsClose');
  await win.waitForTimeout(2500);
  const st = await win.evaluate(() => { const S = window.__visor.S; return [...S.studies.values()].map((s) => `${s.patientId}: ${[...s.series.values()].map((x) => x.modality + ' ' + x.instances.length).join(', ')}`); });
  console.log('estudios en el visor:', st);
  await win.screenshot({ path: OUT + '/dw-4-visor.png' });

  // STOW-RS: enviar un estudio que no está en Orthanc (se borra antes si existe)
  require('child_process').execSync(`for id in $(curl -s -u visor:clave -X POST http://localhost:8042/tools/find -d '{"Level":"Patient","Query":{"PatientID":"021234567"}}' | tr -d '[]" \\n' | tr ',' ' '); do curl -s -u visor:clave -X DELETE http://localhost:8042/patients/$id; done`);
  const before = JSON.parse(require('child_process').execSync('curl -s -u visor:clave http://localhost:8042/statistics')).CountInstances;
  await win.evaluate(async () => { const V = window.__visor; V.handleScan(await window.api.scanPaths(['/home/user/realdata/pydicom-data/data_store/data/MR-SIEMENS-DICOM-WithOverlays.dcm'])); });
  await win.waitForTimeout(2000);
  win.on('dialog', (d) => d.accept());
  await win.evaluate(() => { const V = window.__visor; const st = [...V.S.studies.values()].find((s) => [...s.series.values()].some((x) => x.instances.some((i) => i.path.endsWith('MR-SIEMENS-DICOM-WithOverlays.dcm')))); const se = [...st.series.values()][0]; V.S.viewports[0].seriesUID = se.uid; V.S.active = 0; });
  await win.keyboard.press('Control+p');
  await win.waitForTimeout(800);
  await win.click('#pacsSend');
  await win.waitForTimeout(3000);
  const after = JSON.parse(require('child_process').execSync('curl -s -u visor:clave http://localhost:8042/statistics')).CountInstances;
  console.log('STOW-RS ->', await toast(), '| instancias en Orthanc', before, '->', after);

  // Contraseña incorrecta
  await win.evaluate(() => { document.getElementById('pacsServers').hidden = false; });
  await addServer({ name: 'Orthanc clave mala', url: 'http://localhost:8042/dicom-web', auth: 'basic', user: 'visor', password: 'mala' });
  await win.click('#pacsTest');
  await win.waitForTimeout(1500);
  console.log('contraseña incorrecta ->', await toast());

  if (REMOTE) {
    await addServer({ name: 'Demo pública', url: REMOTE });
    r = await search({ modality: 'MR' });
    console.log('demo pública, RM ->', r.length, 'estudios', await win.evaluate(() => document.getElementById('pacsEmpty').hidden ? '' : document.getElementById('pacsEmpty').textContent)); r.slice(0, 5).forEach((x) => console.log('   ', x));
    await win.screenshot({ path: OUT + '/dw-5-demo.png' });
  }
  console.log('errores de página:', errs);
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
