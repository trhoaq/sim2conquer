import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
for (const [name, w, h] of [['ui-desktop', 1440, 900], ['ui-mobile', 390, 844]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await p.goto('http://127.0.0.1:8766/', { waitUntil: 'networkidle' });
  await p.waitForTimeout(2500);
  await p.selectOption('#projects', 'example');
  await p.click('#open');
  await p.waitForTimeout(800);
  await p.click('#show-waypoints');
  await p.click('#check');
  await p.waitForTimeout(3000);
  await p.screenshot({ path: `${name}.png` });
  console.log(name, 'errors:', errors);
  await p.close();
}
await b.close();
