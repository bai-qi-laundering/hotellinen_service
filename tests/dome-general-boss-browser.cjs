// 老闆頁：巨蛋一般列在巨蛋底下（開放日期標不鎖）；物流後台保留單據上的巨蛋一般，方便刪除。node tests/dome-general-boss-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const HERE = path.join(__dirname, 'open-date-browser'), ROOT = path.join(__dirname, '..');
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); });
}).listen(8747);
const items = [['驛館 房務','驛館','房務','床單'],['驛館 餐廳','驛館','餐廳','口布'],['禾寓','禾寓','房務','床單'],
  ['良一 房務','良一','房務','床單'],['良西 房務','良西','房務','床單'],['文一 房務','文一','房務','床單'],['日航 房務','日航','房務','床單'],['巨蛋 房務','巨蛋','房務','床單'],['巨蛋一般 一般處理','巨蛋一般','一般處理','床單']].map(([hotel,baseName,deptName,item])=>({hotel,baseName,deptName,item}));
const seed = {
  'logistics_records/2026-12-02_巨蛋一般_一般處理': { date: '2026-12-02', hotelKeyword: '巨蛋一般', deptName: '一般處理', items: [{ itemName: '床單', originalQty: '4', actualQty: '4' }] },
  'logistics_records/2026-12-03_巨蛋_一般處理': { date: '2026-12-03', hotelKeyword: '巨蛋', deptName: '一般處理', items: [{ itemName: '床單', originalQty: '6', actualQty: '6' }] },
  'inventory_records/2026-12-03_巨蛋一般 一般處理_床單': { date: '2026-12-03', hotel: '巨蛋一般 一般處理', item: '床單', count: '6' },
  'inventory_config/master_template': { items, deliverySchedules: [] },
  'inventory_config/open_dates': { batches: { '驛館': { openDate: '2026-12-02', key: '驛館', department: '', latestSignedReceiptDate: '2026-11-30', openSetBy: 'signature' } } },
  'inventory_batch_states/驛館': { openDate: '2026-12-02', latestSignedReceiptDate: '2026-11-30', openStartedAt: 1 },
  'inventory_records/2026-12-02_驛館 房務_床單': { date: '2026-12-02', hotel: '驛館 房務', item: '床單', count: '5' },
  'inventory_records/2026-12-02_驛館 餐廳_口布': { date: '2026-12-02', hotel: '驛館 餐廳', item: '口布', count: '3' },
  'logistics_records/2026-12-02_驛館_房務': { date: '2026-12-02', hotelKeyword: '驛館', deptName: '房務', items: [{ itemName: '床單', originalQty: '5', actualQty: '5' }] },
  // 良一: only zeros on the open date -> stays on its date by default, no question asked.
  'inventory_config/open_dates_extra': {},
  'inventory_batch_states/良一': { openDate: '2026-12-02' },
  'inventory_records/2026-12-02_良一 房務_床單': { date: '2026-12-02', hotel: '良一 房務', item: '床單', count: '', doubleCount: '0' },
  // 良西: has quantities; staff answer 取消 -> only the date changes.
  'inventory_batch_states/良西': { openDate: '2026-12-02' },
  'inventory_records/2026-12-02_良西 房務_床單': { date: '2026-12-02', hotel: '良西 房務', item: '床單', count: '3' },
  // 文一: the target date already has data -> refused, nothing changes.
  'inventory_batch_states/文一': { openDate: '2026-12-02' },
  'inventory_records/2026-12-02_文一 房務_床單': { date: '2026-12-02', hotel: '文一 房務', item: '床單', count: '4' },
  'inventory_records/2026-12-03_文一 房務_床單': { date: '2026-12-03', hotel: '文一 房務', item: '床單', count: '9' },
  // 日航: the old receipt is signed -> refused so the signature is not lost.
  'inventory_batch_states/日航': { openDate: '2026-12-02' },
  'inventory_records/2026-12-02_日航 房務_床單': { date: '2026-12-02', hotel: '日航 房務', item: '床單', count: '2' },
  'logistics_records/2026-12-02_日航_房務': { date: '2026-12-02', hotelKeyword: '日航', deptName: '房務', clientSig: 'sig', driverSig: 'sig', items: [{ itemName: '床單', originalQty: '2', actualQty: '2' }] },
};
for (const id of ['良一', '良西', '文一', '日航']) seed['inventory_config/open_dates'].batches[id] = { openDate: '2026-12-02', key: id, department: '', latestSignedReceiptDate: '2026-11-30', openSetBy: 'signature' };
delete seed['inventory_config/open_dates_extra'];
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, seed);
  for (const [name, file] of [['firestore','fake-firestore.js'],['app','fake-app.js'],['storage','fake-storage.js']])
    await page.route(`https://www.gstatic.com/firebasejs/10.13.0/firebase-${name}.js`, r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(HERE + '/' + file, 'utf8') }));
  await page.route(/cdn\.(tailwindcss|jsdelivr)/, r => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('https://script.google.com/**', r => r.fulfill({ status: 500, body: '' }));
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  // The move question uses the page's own modal (usable on iPhone), not a native dialog.
  const answer = async ok => { await page.waitForSelector('#customModal:not(.hidden)', { timeout: 5000 }); const text = await page.evaluate(() => document.getElementById('modalBody').innerText); await page.click(ok ? '#modalOk' : '#modalCancel'); return text; };
  const modalOpen = () => page.evaluate(() => !document.getElementById('customModal').classList.contains('hidden'));
  await page.goto('http://localhost:8747/boss_admin.html');
  await page.waitForFunction(() => typeof window.loadOpenDates === 'function', null, { timeout: 15000 });
  await page.evaluate(() => { document.getElementById('openDatesPanel').hidden = false; return loadOpenDates(); });
  const panel = await page.evaluate(() => document.getElementById('openDatesOutput').innerText);
  check(/巨蛋[\s\S]*不鎖日期（現場自己選）：巨蛋一般 一般處理/.test(panel), 'open-date panel lists 巨蛋一般 under 巨蛋 as date-free');
  await page.evaluate(() => switchMainTab('logistics'));
  await page.waitForTimeout(500);
  const ids = await page.evaluate(() => [...document.querySelectorAll('input[type=date]')].filter(e => e.offsetParent).map(e => e.id));
  await page.evaluate(() => { const s = document.getElementById('logStartDate') || document.getElementById('startDate'); const e = document.getElementById('logEndDate') || document.getElementById('endDate'); if (s) s.value = '2026-12-01'; if (e) e.value = '2026-12-05'; });
  const btn = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.offsetParent && /查詢|撈取|載入|讀取/.test(b.textContent)).map(b => b.textContent.trim()).slice(0, 5));
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => b.offsetParent && /查詢|撈取|載入|讀取/.test(b.textContent)); b && b.click(); });
  await page.waitForTimeout(3000);
  const filter = await page.evaluate(() => [...document.getElementById('fltLogHotel').options].map(o => o.value));
  check(filter.some(v => v.startsWith('巨蛋一般')), 'logistics admin lists the stored 巨蛋一般 receipt so it can be deleted: ' + filter.join('|'));
  const canDelete = await page.evaluate(() => [...document.querySelectorAll('#logTableBody button')].some(b => /deleteRecord\('logistics_records'/.test(b.getAttribute('onclick') || '')));
  check(canDelete, 'listed 巨蛋一般 receipt has the existing delete button');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})();
