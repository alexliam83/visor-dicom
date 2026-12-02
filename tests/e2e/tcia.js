const { _electron: electron } = require('playwright');
const APP = '/home/user/visor-dicom';
const OUT = process.argv[2];
const zips = ['CT_torax_LIDC', 'PT_FDG', 'MG_mamografia', 'CR_torax', 'DX_torax', 'MR_prostata'].map((n) => `/home/user/realdata/tcia/${n}.zip`);
(async () => {
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP], cwd: APP });
  const win = await app.firstWindow();
  const errs = [];
  win.on('pageerror', (e) => errs.push(e.message));
  await win.waitForTimeout(3000);
  const t0 = Date.now();
  const info = await win.evaluate(async (zips) => {
    const V = window.__visor;
    const scan = await window.api.scanPaths(zips);
    V.handleScan(scan);
    const series = [];
    for (const st of V.S.studies.values()) for (const se of st.series.values()) series.push({ uid: se.uid, mod: se.modality, n: se.frames, desc: se.desc, pat: st.patientName });
    return { files: scan.length, series };
  }, zips);
  console.log('escaneo', info.files, 'archivos en', Date.now() - t0, 'ms');
  info.series.forEach((s) => console.log(' ', s.mod, s.n, s.desc, '|', s.pat));
  await win.evaluate(() => window.__visor.setLayout([3, 2]));
  const order = ['CT', 'PT', 'MG', 'CR', 'DX', 'MR'];
  await win.evaluate(async ({ series, order }) => {
    for (let i = 0; i < order.length; i++) {
      const s = series.find((x) => x.mod === order[i]);
      if (s) await window.__visor.loadSeriesInto(i, s.uid);
    }
  }, { series: info.series, order });
  await win.waitForTimeout(4000);
  // Mitad de la serie en CT, PT y MR
  await win.evaluate(() => { const V = window.__visor; [0, 1, 5].forEach((i) => { const vp = V.renderingEngine().getViewport(V.S.viewports[i].id); vp.setImageIdIndex(Math.floor(vp.getImageIds().length / 2)); }); });
  await win.waitForTimeout(2500);
  const ov = await win.evaluate(() => [...document.querySelectorAll('.vp')].map((v) => [...v.querySelectorAll('.ov.bl,.ov.br')].map((o) => o.textContent.replace(/\n/g, ' | ')).join(' || ') + ' ' + (v.querySelector('.hint:not([hidden])')?.textContent || '')));
  ov.forEach((o, i) => console.log(order[i], '::', o));
  await win.screenshot({ path: OUT + '/tcia-grid.png' });
  for (const [i, name] of [[0, 'ct'], [1, 'pt']]) {
    await win.evaluate((i) => { window.__visor.S.active = i; }, i);
    await win.evaluate(() => window.__visor.enterMpr(false));
    await win.waitForTimeout(15000);
    await win.screenshot({ path: `${OUT}/tcia-mpr-${name}.png` });
    await win.evaluate(() => window.__visor.exitMpr());
    await win.waitForTimeout(3000);
  }
  console.log('errores', errs);
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
