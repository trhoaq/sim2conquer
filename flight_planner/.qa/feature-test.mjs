import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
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
await p.waitForTimeout(2500);
console.log('profile visible:', await p.$eval('#profile-panel', e => !e.hidden), '| svg paths:', await p.$$eval('#profile-chart svg path', a => a.length));
// hover chart
const box = await p.$eval('#profile-chart svg', e => { const r = e.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height}; });
await p.mouse.move(box.x + box.w * 0.5, box.y + box.h * 0.5);
await p.waitForTimeout(300);
console.log('tooltip:', (await p.textContent('.profile-tooltip')).slice(0, 80));
await p.screenshot({ path: 'feat-1-check-profile.png' });
// play then scrub to collision, screenshot with profile synced
await p.click('#play');
await p.waitForTimeout(1200);
await p.$eval('#scrub', el => { el.value = String(Number(el.max) * 0.99); el.dispatchEvent(new Event('input')); });
await p.waitForTimeout(500);
console.log('sim:', await p.textContent('#simulation'), '| warn:', await p.$eval('#sim-warn', e => !e.hidden));
await p.screenshot({ path: 'feat-2-sim-profile.png' });
// click chart to seek
await p.mouse.click(box.x + box.w * 0.25, box.y + box.h * 0.5);
await p.waitForTimeout(300);
console.log('after chart seek:', await p.textContent('#simulation'));
// export download
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#download-plan')]);
console.log('download plan:', dl.suggestedFilename());
const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('#download-kml')]);
console.log('download kml:', dl2.suggestedFilename());
// FPV
await p.click('#fpv');
await p.waitForTimeout(1500);
await p.screenshot({ path: 'feat-3-fpv.png' });
console.log('errors', errors);
await b.close();
