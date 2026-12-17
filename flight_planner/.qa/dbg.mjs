import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on('console', m => console.log('CONSOLE', m.type(), m.text()));
await p.goto('http://127.0.0.1:8767/', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
await p.screenshot({ path: 'dbg.png' });
const stats = await p.evaluate(async () => {
  const r = await fetch('/lod/node_0_0_0.bin');
  const head = await r.arrayBuffer();
  return { bytes: r.headers.get('content-type'), len: head.byteLength };
});
console.log(stats);
await b.close();
