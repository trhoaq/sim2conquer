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
await p.waitForTimeout(1000);
await p.click('#play');
await p.waitForTimeout(800);
// scrub to 99.5% (blocked zone at 72.4-73.7)
await p.$eval('#scrub', el => { el.value = String(Number(el.max) * 0.995); el.dispatchEvent(new Event('input')); });
await p.waitForTimeout(500);
console.log('scrub:', await p.textContent('#simulation'), '| warn hidden:', await p.$eval('#sim-warn', e => e.hidden), '| pause label:', await p.textContent('#pause-label'));
// FPV at collision point
await p.click('#fpv');
await p.waitForTimeout(1200);
await p.screenshot({ path: 'sim-fpv-collision.png' });
console.log('fpv active:', await p.$eval('#fpv', e => e.getAttribute('aria-pressed')), 'errors', errors);
await b.close();
