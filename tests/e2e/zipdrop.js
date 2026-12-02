const { _electron: electron } = require('playwright');
const fs = require('fs');
const APP = '/home/user/visor-dicom';
const launch = (extra) => electron.launch({ executablePath: require(APP + '/node_modules/electron'), args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP, ...extra], cwd: APP });
const count = (win) => win.evaluate(() => { const S = window.__visor.S; let n = 0; for (const st of S.studies.values()) for (const se of st.series.values()) n += se.instances.length; return { studies: S.studies.size, instances: n, vp: [...document.querySelectorAll('.vp .ov.bl')].map((e) => e.textContent.split('\n')[0]) }; });
(async () => {
  // A) ZIP por línea de comandos
  let app = await launch(['/home/user/estudio.zip']);
  let win = await app.firstWindow();
  await win.waitForTimeout(7000);
  console.log('A zip por argumento:', JSON.stringify(await count(win)));
  await app.close();

  // B) Soltar archivos sin ruta (contenido) + C) soltar con uri-list
  app = await launch([]);
  win = await app.firstWindow();
  await win.waitForTimeout(3000);
  const b64 = fs.readFileSync('/home/user/anidado.zip').toString('base64');
  await win.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'anidado.zip'));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, b64);
  await win.waitForTimeout(4000);
  console.log('B soltar ZIP anidado sin ruta:', JSON.stringify(await count(win)));
  await win.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/uri-list', 'file:///home/user/estudio.zip\r\n');
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await win.waitForTimeout(6000);
  console.log('C soltar con uri-list:', JSON.stringify(await count(win)));
  await win.screenshot({ path: process.argv[2] });
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
