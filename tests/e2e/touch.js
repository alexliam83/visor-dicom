// Prueba táctil emulando iPad e iPhone (versión web servida con `vite preview`).
const { chromium, devices } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2];
const URL_ = process.argv[3] || 'http://localhost:4173/';
const files = fs.readdirSync('/home/user/testdata').map((f) => '/home/user/testdata/' + f);

async function pinch(page, cdp, box, from, to) {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const pts = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + ((to - from) * k) / 10) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  for (const [name, dev] of [['ipad', devices['iPad Pro 11']], ['iphone', devices['iPhone 15']]]) {
    const ctx = await browser.newContext({ ...dev });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(URL_);
    await page.waitForTimeout(3000);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.tap('#btnOpen')]);
    await chooser.setFiles(files);
    await page.waitForTimeout(5000);
    const info = () => page.evaluate(() => ({ layout: window.__visor.S.layout.join('x'), vps: [...document.querySelectorAll('.vp')].filter((v) => v.style.display !== 'none').length, zoom: (document.querySelector('.vp.active .ov.br')?.textContent || '').split('\n')[1], img: (document.querySelector('.vp.active .ov.bl')?.textContent || '').split('\n')[0], drawerL: document.body.classList.contains('show-left'), drawerR: document.body.classList.contains('show-right') }));
    console.log(name, 'cargado', JSON.stringify(await info()));
    await page.screenshot({ path: `${OUT}/touch-${name}-1.png` });

    if (name === 'iphone') {
      // Abrir el cajón y tocar la miniatura del TC
      await page.tap('#btnLeft');
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${OUT}/touch-${name}-cajon.png` });
      await page.locator('.thumb').nth(1).tap();
      await page.waitForTimeout(2500);
      console.log(name, 'tras tocar miniatura', JSON.stringify(await info()));
    } else {
      await page.locator('.vp').nth(1).tap();
    }
    const vp = page.locator('.vp.active .el');
    const box = await vp.boundingBox();
    const cdp = await ctx.newCDPSession(page);
    await pinch(page, cdp, box, 40, 140);
    await page.waitForTimeout(800);
    console.log(name, 'tras pellizcar', JSON.stringify(await info()));
    // Doble toque para maximizar
    if (name === 'ipad') {
      await vp.tap({ position: { x: 30, y: 30 } });
      await page.waitForTimeout(120);
      await vp.tap({ position: { x: 30, y: 30 } });
      await page.waitForTimeout(800);
      console.log(name, 'tras doble toque', JSON.stringify(await info()));
      await page.screenshot({ path: `${OUT}/touch-${name}-max.png` });
    }
    await page.tap('#btnRight');
    await page.waitForTimeout(500);
    console.log(name, 'cajón derecho', JSON.stringify(await info()));
    await page.screenshot({ path: `${OUT}/touch-${name}-panel.png` });
    console.log(name, 'errores', errs);
    await ctx.close();
  }
  await browser.close();
})().catch((e) => { console.error('FALLO', e); process.exit(1); });
