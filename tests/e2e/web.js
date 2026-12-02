// Prueba de la versión web (navegador) servida con `vite preview`.
// Requiere: VISOR_ORTHANC=http://localhost:8042 npx vite preview  (Orthanc con usuario visor / clave)
// Variables: BROWSER=chromium|webkit, TESTDATA (carpeta), ZIP_A, ZIP_B (ZIP de estudios), DW=1 para probar DICOMweb
const pw = require('playwright');
const BROWSER = process.env.BROWSER || 'chromium';
const TESTDATA = process.env.TESTDATA || '/home/user/testdata';
const ZIP_A = process.env.ZIP_A || '/home/user/realdata/tcia/MR_prostata.zip';
const ZIP_B = process.env.ZIP_B || '/home/user/realdata/tcia/MG_mamografia.zip';
const DW = process.env.DW !== '0';
const fs = require('fs');
const OUT = process.argv[2];
const URL_ = process.argv[3] || 'http://localhost:4173/';
(async () => {
  const browser = await pw[BROWSER].launch(BROWSER === 'chromium' ? { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } : {});
  console.log('navegador', BROWSER, browser.version());
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, acceptDownloads: true });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await page.goto(URL_);
  await page.waitForTimeout(3000);
  const count = () => page.evaluate(() => { const S = window.__visor.S; let n = 0; for (const st of S.studies.values()) for (const se of st.series.values()) n += se.instances.length; return { plataforma: window.__visor.platform.kind, estudios: S.studies.size, instancias: n, visores: [...document.querySelectorAll('.vp .ov.bl')].map((e) => e.textContent.split('\n')[0]) }; });
  console.log('arranque', JSON.stringify(await count()));

  // 1) Abrir archivos con el selector
  let [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btnOpen')]);
  await chooser.setFiles(fs.readdirSync(TESTDATA).map((f) => `${TESTDATA}/${f}`));
  await page.waitForTimeout(5000);
  console.log('selector de archivos', JSON.stringify(await count()));
  await page.screenshot({ path: OUT + '/web-1.png' });

  // 2) Abrir ZIP con el selector
  [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btnOpen')]);
  await chooser.setFiles(ZIP_A);
  await page.waitForTimeout(5000);
  console.log('ZIP con selector', JSON.stringify(await count()));

  // 3) Soltar un archivo
  const b64 = fs.readFileSync(ZIP_B).toString('base64');
  await page.evaluate((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'mamo.zip'));
    for (const t of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, b64);
  await page.waitForTimeout(5000);
  console.log('soltar ZIP', JSON.stringify(await count()));

  // 4) Etiquetas y captura
  await page.keyboard.press('Control+t');
  await page.waitForTimeout(1500);
  console.log('etiquetas:', await page.evaluate(() => document.getElementById('tagsCount').textContent));
  await page.click('#tagsClose');
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click('#btnExport')]);
  console.log('captura descargada:', dl.suggestedFilename());

  // 5) MPR de la serie con más cortes
  await page.evaluate(async () => {
    const V = window.__visor;
    const se = [...V.S.studies.values()].flatMap((s) => [...s.series.values()]).sort((a, b) => b.instances.length - a.instances.length)[0];
    await V.loadSeriesInto(0, se.uid);
    V.S.active = 0;
    await V.enterMpr(false);
  });
  await page.waitForTimeout(8000);
  console.log('MPR:', await page.evaluate(() => ({ activo: !!window.__visor.S.mpr, lienzos: document.querySelectorAll('#mprGrid canvas').length })));
  await page.screenshot({ path: OUT + '/web-2-mpr.png' });
  await page.evaluate(() => window.__visor.exitMpr());
  await page.waitForTimeout(1500);

  // 6) DICOMweb desde el navegador (Orthanc a través del proxy de vite preview)
  if (!DW) { console.log('errores:', errs.slice(0, 10)); await browser.close(); process.exit(errs.length ? 1 : 0); }
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(800);
  const f = page.locator('#pacsForm');
  await f.locator('[name=name]').fill('Orthanc (web)');
  await f.locator('[name=url]').fill(new URL('/orthanc/dicom-web', URL_).href);
  await f.locator('[name=auth]').selectOption('basic');
  await f.locator('[name=user]').fill('visor');
  await f.locator('[name=password]').fill('clave');
  await f.locator('[type=submit]').click();
  await page.waitForTimeout(800);
  await page.evaluate(() => { const fm = document.getElementById('pacsSearch'); fm.elements.patientId.value = 'ACRIN'; fm.requestSubmit(); });
  await page.waitForSelector('#pacsBody tr', { timeout: 30000 });
  console.log('búsqueda QIDO-RS:', await page.evaluate(() => [...document.querySelectorAll('#pacsBody tr')].map((tr) => tr.children[2].textContent)));
  const t0 = Date.now();
  await page.dblclick('#pacsBody tr');
  await page.waitForFunction(() => /Abierto/.test(document.querySelector('#pacsBody .stcell')?.textContent || ''), null, { timeout: 120000 });
  console.log('descarga WADO-RS en', Date.now() - t0, 'ms');
  await page.click('#pacsClose');
  await page.waitForTimeout(2500);
  console.log('tras descargar', JSON.stringify(await count()));
  await page.screenshot({ path: OUT + '/web-3-pacs.png' });
  console.log('errores:', errs.slice(0, 10));
  await browser.close();
  process.exit(errs.length ? 1 : 0);
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
