// 盤點頁不讀特處對點單（含舊的、仍帶 inventoryHotel 的紀錄）；一般部門照舊帶入。node tests/sendwash-special-ignored-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8739);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.__seed = {
    'inventory_config/master_template': { items: [{ hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '特處床單' }, { hotel: '驛館 房務', baseName: '驛館', deptName: '房務', item: '浴巾' }],
      sendwashSettings: [{ hotel: '驛館', department: '房務', item: '浴巾', unit: '條', enabled: '是' }], deliverySchedules: [] },
    'sendwash_records/old-special': { hotel: '好六', department: '特處', inventoryHotel: '好六 特處', sourceDate: '2026-12-12', targetDate: '2026-12-13', items: [{ item: '特處床單', quantity: '4', unit: '件' }], revision: 1 },
    'sendwash_records/room': { hotel: '驛館', department: '房務', inventoryHotel: '驛館 房務', sourceDate: '2026-12-12', targetDate: '2026-12-13', items: [{ item: '浴巾', quantity: '7', unit: '條' }], revision: 1 } }; });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-(functions|storage)\.js/, r => r.fulfill({ contentType: 'text/javascript', body: 'export const getFunctions=()=>({});export const httpsCallable=()=>async()=>({data:{}});export const getStorage=()=>({});export const ref=()=>({});export const uploadString=async()=>{};export const getDownloadURL=async()=>"";' }));
  await page.goto('http://localhost:8739/index.html');
  await page.waitForFunction(() => typeof window.attachSendwashListener === 'function' && typeof window.sendwashPendingItems === 'function', null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const pending = async hotel => page.evaluate(async h => { await window.attachSendwashListener(['2026-12-13'], h); await new Promise(r => setTimeout(r, 300)); return window.sendwashPendingItems('2026-12-13', h); }, hotel);
  check(JSON.stringify(await pending('好六 特處')) === '[]', 'an old 特處 sheet linked to inventory is ignored by the inventory page');
  check(JSON.stringify(await pending('驛館 房務')).includes('浴巾'), 'a normal department sheet still flows into inventory');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
