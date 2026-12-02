const { _electron: electron } = require('playwright');
const fs = require('fs');
const APP = '/home/user/visor-dicom';
const files = JSON.parse(fs.readFileSync(process.argv[2]));
(async () => {
  const app = await electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP], cwd: APP });
  const win = await app.firstWindow();
  await win.waitForTimeout(3000);
  const res = [];
  for (const f of files) {
    const scan = await win.evaluate((p) => window.api.scanPaths([p]).then((r) => r.length), f.p);
    let r;
    try {
      r = await Promise.race([win.evaluate((p) => window.__visor.testLoad(p).then((x) => ({ ok: true, ...x }), (e) => ({ ok: false, err: String(e?.message || e?.error || JSON.stringify(e)).slice(0, 160) })), f.p), new Promise((res) => setTimeout(() => res({ ok: false, err: 'timeout' }), 20000))]);
    } catch (e) { r = { ok: false, err: String(e).slice(0, 160) }; }
    res.push({ ...f, scan, ...r });
  }
  fs.writeFileSync(process.argv[3], JSON.stringify(res, null, 1));
  const bad = res.filter((x) => !x.ok || !x.scan);
  console.log(`decodificados ${res.filter((x) => x.ok).length}/${res.length}; reconocidos en escaneo ${res.filter((x) => x.scan).length}/${res.length}`);
  bad.forEach((x) => console.log(`${x.ok ? 'OK ' : 'ERR'} scan=${x.scan} ${x.mod} ${x.ts} ${x.pi} b${x.bits} f${x.frames} ${x.p.replace('/home/user/realdata/', '')} :: ${x.err || ''}`));
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
