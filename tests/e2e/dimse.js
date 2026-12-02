// Prueba del cliente DICOM clásico (DIMSE) contra Orthanc local (AE ORTHANC, puerto 4242).
// Orthanc debe tener dado de alta VISORDICOM -> 127.0.0.1:11112 para C-MOVE.
const { _electron: electron } = require('playwright');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');
const APP = '/home/user/visor-dicom';
const OUT = process.argv[2];
(async () => {
  const cfg = os.homedir() + '/.config/Visor DICOM';
  fs.rmSync(cfg + '/dicomweb.json', { force: true });
  fs.rmSync(cfg + '/cache', { recursive: true, force: true });
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP], cwd: APP });
  const win = await app.firstWindow();
  const errs = [];
  win.on('pageerror', (e) => errs.push(e.message));
  await win.waitForTimeout(3000);
  const toast = () => win.evaluate(() => document.getElementById('toast').textContent);
  const rows = () => win.evaluate(() => [...document.querySelectorAll('#pacsBody tr')].map((tr) => [...tr.children].slice(1, 9).map((td) => td.textContent).join(' | ')));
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
  const retrieve = async (patientId) => {
    await search({ patientId });
    const t0 = Date.now();
    await win.dblclick('#pacsBody tr');
    await win.waitForFunction(() => /Abierto|fallo|Error|no recibió|rechaza/i.test(document.querySelector('#pacsBody .stcell')?.textContent || ''), null, { timeout: 180000 });
    return `${await win.evaluate(() => document.querySelector('#pacsBody .stcell').textContent)} en ${Date.now() - t0} ms`;
  };
  const instances = () => win.evaluate(() => [...window.__visor.S.studies.values()].map((s) => `${s.patientId}: ${[...s.series.values()].map((x) => x.modality + ' ' + x.instances.length).join(', ')}`));

  await win.keyboard.press('Control+p');
  await win.waitForTimeout(800);
  const f = win.locator('#pacsForm');
  await f.locator('[name=name]').fill('Orthanc (DICOM)');
  await f.locator('[name=type]').selectOption('dimse');
  await f.locator('[name=aet]').fill('ORTHANC');
  await f.locator('[name=host]').fill('127.0.0.1');
  await f.locator('[name=port]').fill('4242');
  await f.locator('[name=callingAet]').fill('VISORDICOM');
  await f.locator('[name=method]').selectOption('C-MOVE');
  await f.locator('[name=localPort]').fill('11112');
  await win.screenshot({ path: OUT + '/dimse-1-formulario.png' });
  await f.locator('[type=submit]').click();
  await win.waitForTimeout(800);
  console.log('servidor:', await win.evaluate(() => document.querySelector('#pacsServerList .srv small').textContent));
  await win.click('#pacsTest');
  await win.waitForTimeout(2000);
  console.log('C-ECHO ->', await toast());

  const all = await search({});
  console.log('C-FIND todos ->', all.length); all.forEach((r) => console.log('   ', r));
  console.log('C-FIND CT ->', (await search({ modality: 'CT' })).length, '| paciente acrin ->', (await search({ patientName: 'acrin' })).length, '| 2009-2011 ->', (await search({ dateFrom: '2009-01-01', dateTo: '2011-12-31' })).length);
  await win.screenshot({ path: OUT + '/dimse-2-busqueda.png' });

  console.log('C-MOVE RM ->', await retrieve('Prostate'));
  // Cambiar a C-GET y bajar el PET
  await win.locator('#pacsServerList .srv').first().click();
  await f.locator('[name=method]').selectOption('C-GET');
  await f.locator('[type=submit]').click();
  await win.waitForTimeout(800);
  console.log('C-GET PET ->', await retrieve('ACRIN'));
  await win.click('#pacsClose');
  await win.waitForTimeout(2500);
  console.log('en el visor:', await instances());
  await win.screenshot({ path: OUT + '/dimse-3-visor.png' });

  // C-STORE de un estudio que no está en Orthanc
  execSync(`for id in $(curl -s -u visor:clave -X POST http://localhost:8042/tools/find -d '{"Level":"Patient","Query":{"PatientID":"021234567"}}' | tr -d '[]" \\n' | tr ',' ' '); do curl -s -u visor:clave -X DELETE http://localhost:8042/patients/$id; done`);
  const before = JSON.parse(execSync('curl -s -u visor:clave http://localhost:8042/statistics')).CountInstances;
  await win.evaluate(async () => { const V = window.__visor; V.handleScan(await window.api.scanPaths(['/home/user/realdata/pydicom-data/data_store/data/MR-SIEMENS-DICOM-WithOverlays.dcm'])); });
  await win.waitForTimeout(2000);
  win.on('dialog', (d) => d.accept());
  await win.evaluate(() => { const V = window.__visor; const st = [...V.S.studies.values()].find((s) => s.patientId === '021234567'); V.S.viewports[0].seriesUID = [...st.series.values()][0].uid; V.S.active = 0; });
  await win.keyboard.press('Control+p');
  await win.waitForTimeout(800);
  await win.click('#pacsSend');
  await win.waitForTimeout(4000);
  const after = JSON.parse(execSync('curl -s -u visor:clave http://localhost:8042/statistics')).CountInstances;
  console.log('C-STORE ->', await toast(), '| Orthanc', before, '->', after);

  // AE Title equivocado
  await win.evaluate(() => { document.getElementById('pacsServers').hidden = false; document.getElementById('pacsNew').click(); });
  await f.locator('[name=name]').fill('Puerto cerrado');
  await f.locator('[name=type]').selectOption('dimse');
  await f.locator('[name=aet]').fill('ORTHANC');
  await f.locator('[name=host]').fill('127.0.0.1');
  await f.locator('[name=port]').fill('4299');
  await f.locator('[type=submit]').click();
  await win.waitForTimeout(800);
  await win.click('#pacsTest');
  await win.waitForTimeout(2500);
  console.log('puerto cerrado ->', await toast());
  console.log('errores de página:', errs);
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
