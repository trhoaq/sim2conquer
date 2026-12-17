import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
p.on('pageerror', e => errors.push(e.message));
p.on('console', m => { if (m.type() === 'error') errors.push(m.type() + ':' + m.text()); });
await p.goto('http://127.0.0.1:8767/', { waitUntil: 'domcontentloaded' });
await p.waitForFunction(() => document.getElementById('point-status')?.textContent.includes('cụm'), null, { timeout: 30000 });
await p.selectOption('#projects', 'example');
await p.click('#open');
await p.waitForTimeout(1200);
// switch to 3D then play
await p.click('#perspective');
await p.waitForTimeout(600);
await p.click('#play');
await p.waitForTimeout(1500);
console.log('playing:', await p.textContent('#simulation'), '| alt:', await p.textContent('#sim-alt'), '| warn hidden:', await p.$eval('#sim-warn', e => e.hidden));
await p.screenshot({ path: 'sim-1-playing.png' });
// pause
await p.click('#pause');
await p.waitForTimeout(400);
const d1 = await p.textContent('#simulation');
await p.waitForTimeout(1200);
const d2 = await p.textContent('#simulation');
console.log('paused stable:', d1 === d2, d1, '| pause label:', await p.textContent('#pause-label'));
// scrub to near end (blocked segment)
await p.$eval('#scrub', el => { el.value = String(Number(el.max) * 0.96); el.dispatchEvent(new Event('input')); });
await p.waitForTimeout(500);
console.log('after scrub:', await p.textContent('#simulation'), '| warn hidden:', await p.$eval('#sim-warn', e => e.hidden));
await p.screenshot({ path: 'sim-2-collision.png' });
// FPV view
await p.click('#fpv');
await p.waitForTimeout(1500);
console.log('fpv pressed:', await p.$eval('#fpv', e => e.getAttribute('aria-pressed')));
await p.screenshot({ path: 'sim-3-fpv.png' });
console.log('errors', errors);
await b.close();
