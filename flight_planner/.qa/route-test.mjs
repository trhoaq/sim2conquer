import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
for (const [name, w, h] of [['route-desktop', 1440, 900], ['route-1366', 1366, 768]]) {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push(m.type() + ':' + m.text()); });
  await p.goto('http://127.0.0.1:8767/', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => document.getElementById('point-status')?.textContent.includes('cụm'), null, { timeout: 30000 });
  await p.selectOption('#projects', 'example');
  await p.click('#open');
  await p.waitForTimeout(1000);
  await p.click('#show-waypoints');
  await p.click('#check');
  await p.waitForTimeout(3000);
  // overlap checks between visible floating panels
  const boxes = await p.evaluate(() => {
    const ids = ['#editor', '.editor', '.side-panels', '.map-sim', '.map-help', '.view-rail'];
    const sel = ['.editor', '.side-panels', '.map-sim', '.profile-panel', '.results'];
    const out = {};
    for (const s of sel) { const el = document.querySelector(s); if (el && el.offsetParent !== null) { const r = el.getBoundingClientRect(); out[s] = [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)]; } }
    return out;
  });
  const overlap = (a, b) => !(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]);
  const keys = Object.keys(boxes);
  const bad = [];
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) if (overlap(boxes[keys[i]], boxes[keys[j]])) bad.push([keys[i], keys[j]]);
  console.log(name, 'boxes', JSON.stringify(boxes), 'overlaps', JSON.stringify(bad), 'route:', await p.textContent('#route-length'), 'errors', errors);
  await p.screenshot({ path: `${name}.png` });
  // play and go
  await p.click('#play');
  await p.waitForTimeout(4000);
  await p.screenshot({ path: `${name}-play.png` });
  await p.close();
}
await b.close();
