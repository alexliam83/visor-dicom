const { _electron: electron } = require('playwright');
const fs = require('fs');
const APP = '/home/user/visor-dicom';
const OUT = process.argv[3];
const res = JSON.parse(fs.readFileSync(process.argv[2])).filter((x) => x.ok);
const seen = new Set(); const pick = [];
for (const x of res) { const k = `${x.mod}|${x.ts}|${x.pi}`; if (!seen.has(k)) { seen.add(k); pick.push(x); } }
(async () => {
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP], cwd: APP });
  const win = await app.firstWindow();
  await win.waitForTimeout(3000);
  await win.evaluate(() => window.__visor.setLayout([3, 3]));
  for (let page = 0; page * 9 < pick.length; page++) {
    const group = pick.slice(page * 9, page * 9 + 9);
    await win.evaluate(async (paths) => {
      const V = window.__visor;
      const scan = await window.api.scanPaths(paths);
      V.handleScan(scan);
      const uidFor = (p) => { for (const st of V.S.studies.values()) for (const se of st.series.values()) if (se.instances.some((i) => i.path === p)) return se.uid; };
      for (let i = 0; i < 9; i++) { if (paths[i]) await V.loadSeriesInto(i, uidFor(paths[i])); }
    }, group.map((g) => g.p));
    await win.waitForTimeout(2500);
    const labels = await win.evaluate(() => [...document.querySelectorAll('.vp')].map((v) => (v.querySelector('.hint:not([hidden])')?.textContent || 'ok')));
    group.forEach((g, i) => console.log(`p${page} v${i} ${g.mod} ${g.ts.split('.').slice(-2).join('.')} ${g.pi} f${g.frames} ${g.p.split('/').pop()} -> ${labels[i]}`));
    await win.screenshot({ path: `${OUT}/vis-${page}.png` });
  }
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
