// 花季制服不鎖日期；花季其他部門還沒有開放日期時，也能先開制服。node tests/flower-uniform-free-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8744);
const rows = [['花季Ａ館','房務','床單'],['花季','裸湯','浴巾'],['花季','餐廳','口布'],['花季','制服','廚衣'],['花季','回洗','床單'],['花季','特處','特處床單']]
  .map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + (deptName === '房務' ? '' : ' ' + deptName) }));
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, deliverySchedules: [], sendwashSettings: [] },
    'inventory_config/open_dates': { batches: { '花季A館': { openDate: '2026-12-27', key: '花季A館', department: '' } } },
    'inventory_batch_states/花季': { openDate: '2026-12-27' } });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-(functions|storage)\.js/, r => r.fulfill({ contentType: 'text/javascript', body: 'export const getFunctions=()=>({});export const httpsCallable=()=>async()=>({data:{}});export const getStorage=()=>({});export const ref=()=>({});export const uploadString=async()=>{};export const getDownloadURL=async()=>"";' }));
  await page.clock.setFixedTime(new Date('2026-12-26T04:00:00Z'));
  await page.goto('http://localhost:8744/index.html');
  await page.waitForFunction(() => typeof window.inventoryBatchGuard === 'function', null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const st = () => page.evaluate(() => ({ open: !document.getElementById('hotelView').classList.contains('hidden'), dept: currentDept, depts: [...document.getElementById('deptSelect').options].map(o => o.value),
    disabled: document.getElementById('datePicker').disabled, hint: document.getElementById('inventoryDateLockHint').hidden ? '' : document.getElementById('inventoryDateLockHint').textContent,
    msg: document.getElementById('msgModal').classList.contains('hidden') ? '' : document.getElementById('msgText').innerText }));
  const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  await page.evaluate(() => goToHotel('花季'));
  let s1 = await st();
  check(s1.open && s1.dept === '制服' && !s1.disabled && !s1.hint, '花季 without an open date still opens on 制服 with a free date: ' + JSON.stringify(s1));
  await page.evaluate(() => changeDept('裸湯'));
  s1 = await st();
  check(s1.disabled && s1.hint.includes('尚未設定'), 'switching to 裸湯 shows it has no open date yet');
  await page.evaluate(() => { goHome(); goToHotel('花季Ａ館'); });
  s1 = await st();
  check(s1.open && s1.disabled && s1.hint.includes('2026-12-27'), '花季Ａ館 房務 stays locked to its open date');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
