import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
p.on('pageerror', e => errors.push(e.message));
p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ':' + m.text()); });
const t0 = Date.now();
await p.goto('http://127.0.0.1:8767/', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => document.getElementById('point-status')?.textContent.includes('cụm'), null, { timeout: 30000 });
await p.waitForTimeout(4000);
console.log('status overview:', await p.textContent('#point-status'));
await p.screenshot({ path: 'lod-1-overview.png' });
// zoom in progressively at map center-right area
await p.mouse.move(760, 450);
for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, -320); await p.waitForTimeout(500); }
await p.waitForTimeout(2500);
console.log('status mid:', await p.textContent('#point-status'));
await p.screenshot({ path: 'lod-2-mid.png' });
for (let i = 0; i < 10; i++) { await p.mouse.wheel(0, -320); await p.waitForTimeout(400); }
await p.waitForTimeout(2500);
console.log('status close:', await p.textContent('#point-status'));
await p.screenshot({ path: 'lod-3-close.png' });
// 3D mode
await p.click('#perspective');
await p.waitForTimeout(2500);
console.log('status 3d:', await p.textContent('#point-status'));
await p.screenshot({ path: 'lod-4-3d.png' });
console.log('elapsed ms', Date.now() - t0, 'errors', errors);
await b.close();
