const { _electron: electron } = require('playwright');
const OUT = process.argv[2];
const APP = '/home/user/visor-dicom';
(async () => {
  const app = await electron.launch({
    executablePath: require(APP + '/node_modules/electron'),
    args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', APP, '/home/user/testdata'],
    cwd: APP,
  });
  const win = await app.firstWindow();
  const logs = [];
  win.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await win.setViewportSize({ width: 1600, height: 950 }).catch(() => {});
  await win.waitForTimeout(6000);
  await win.screenshot({ path: OUT + '/01-grid.png' });
  const state = await win.evaluate(() => {
    const S = window.__visor?.S;
    return S && { studies: S.studies.size, vps: S.viewports.map((v) => v.seriesUID && v.seriesUID.slice(-6)), cpu: document.querySelector('[data-key=mpr]')?.disabled };
  });
  console.log('STATE', JSON.stringify(state));
  // Herramienta de longitud: dibujar en el visor activo
  await win.evaluate(() => window.__visor.onTool('len'));
  const box = await win.locator('.vp').first().boundingBox();
  await win.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.4);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, { steps: 8 });
  await win.mouse.up();
  await win.evaluate(() => window.__visor.onTool('ell'));
  await win.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.3);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.42, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(800);
  await win.screenshot({ path: OUT + '/02-meas.png' });
  // Tema claro
  await win.click('#themes [data-mode=light]');
  await win.waitForTimeout(500);
  await win.screenshot({ path: OUT + '/03-light.png' });
  await win.click('#themes [data-mode=dark]');
  // Etiquetas
  await win.keyboard.press('Control+t');
  await win.waitForTimeout(1500);
  await win.screenshot({ path: OUT + '/04-tags.png' });
  await win.click('#tagsClose');
  // Visor del TC: recorrer cortes, preset, cine
  const box2 = await win.locator('.vp').nth(1).boundingBox();
  await win.mouse.click(box2.x + 30, box2.y + box2.height - 30);
  for (let i = 0; i < 40; i++) await win.keyboard.press('ArrowDown');
  await win.keyboard.press('2');
  await win.waitForTimeout(600);
  await win.screenshot({ path: OUT + '/04b-ct.png' });
  // MPR
  await win.evaluate(() => window.__visor.doAction('mpr'));
  await win.waitForTimeout(12000);
  await win.screenshot({ path: OUT + '/05-mpr.png' });
  await win.click('#mprModes [data-mode=mip]');
  await win.waitForTimeout(1500);
  await win.screenshot({ path: OUT + '/05b-mip.png' });
  await win.evaluate(() => window.__visor.exitMpr());
  await win.waitForTimeout(2500);
  await win.screenshot({ path: OUT + '/06-back.png' });
  console.log(logs.filter((l) => !l.includes('Download the React')).slice(-40).join('\n'));
  await app.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
