// 巨蛋一般不跟簽單規則：日期不鎖，也不受巨蛋影響。node tests/dome-general-free-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8745);
const rows = [['巨蛋','房務','床單'],['巨蛋','特處','特處床單'],['巨蛋一般','一般處理','床單']]
  .map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + (deptName === '房務' ? '' : ' ' + deptName) }));
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, deliverySchedules: [], sendwashSettings: [] },
    'inventory_config/open_dates': { batches: { '巨蛋': { openDate: '2027-01-02', key: '巨蛋', department: '' } } },
    'inventory_batch_states/巨蛋': { openDate: '2027-01-02' } });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-(functions|storage)\.js/, r => r.fulfill({ contentType: 'text/javascript', body: 'export const getFunctions=()=>({});export const httpsCallable=()=>async()=>({data:{}});export const getStorage=()=>({});export const ref=()=>({});export const uploadString=async()=>{};export const getDownloadURL=async()=>"";' }));
  await page.clock.setFixedTime(new Date('2026-12-26T04:00:00Z'));
  await page.goto('http://localhost:8745/index.html');
  await page.waitForFunction(() => typeof window.inventoryBatchGuard === 'function', null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const st = () => page.evaluate(() => ({ open: !document.getElementById('hotelView').classList.contains('hidden'), dept: currentDept, depts: [...document.getElementById('deptSelect').options].map(o => o.value),
    disabled: document.getElementById('datePicker').disabled, hint: document.getElementById('inventoryDateLockHint').hidden ? '' : document.getElementById('inventoryDateLockHint').textContent,
    msg: document.getElementById('msgModal').classList.contains('hidden') ? '' : document.getElementById('msgText').innerText }));
  const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  await page.evaluate(() => goToHotel('巨蛋一般'));
  let s1 = await st();
  check(s1.open && !s1.disabled && !s1.hint, '巨蛋一般 opens with a free date and no lock: ' + JSON.stringify(s1));
  const saved = await page.evaluate(async () => { try { await window.__fs.runTransaction({}, async tx => { const c = await window.inventoryBatchGuard(tx, '2026-12-28', '巨蛋一般 一般處理'); c(); }); return 'ok'; } catch (e) { return e.message; } });
  check(saved === 'ok', '巨蛋一般 can save on any date: ' + saved);
  check(!(await page.evaluate(() => window.__fs.get('inventory_batch_states/巨蛋').openStartedAt)), 'saving 巨蛋一般 does not touch 巨蛋');
  await page.evaluate(() => { goHome(); goToHotel('巨蛋'); });
  s1 = await st();
  check(s1.open && s1.disabled && s1.hint.includes('2027-01-02'), '巨蛋 stays locked to its open date');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
