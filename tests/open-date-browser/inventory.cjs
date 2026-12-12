// 用模擬的 Firebase 在瀏覽器跑盤點頁開放日期流程：node tests/open-date-browser/inventory.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const HERE = __dirname, ROOT = path.join(HERE, '..', '..');
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); });
}).listen(8731);
const items = [
  ['驛館 房務','驛館','房務','床單'], ['驛館 法餐','驛館','法餐','口布'], ['喜達絲','喜達絲','房務','床單'],
  ['H2O','H2O','房務','床單'], ['H2O 制服','H2O','制服','制服'], ['禾寓','禾寓','房務','床單'],
].map(([hotel, baseName, deptName, item]) => ({ hotel, baseName, deptName, item }));
const schedules = [{ hotel: '驛館', department: '法餐', days: [2, 4, 6], rule: '收件後的下一個收送日' }];
const seed = {
  'inventory_config/master_template': { items, deliverySchedules: schedules, sendwashSettings: [] },
  'inventory_config/open_dates': { batches: {
    '驛館': { openDate: '2026-12-02', key: '驛館', department: '' },
    '驛館__法餐': { openDate: '2026-12-03', key: '驛館', department: '法餐' },
    '喜達絲': { openDate: '2026-12-02', key: '喜達絲', department: '' },
    'H2O': { openDate: '2026-12-01', key: 'H2O', department: '' } } },
  'inventory_batch_states/驛館': { openDate: '2026-12-02' },
  'inventory_batch_states/喜達絲': { openDate: '2026-12-02' },
};
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch(); const page = await browser.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(s => { window.__seed = s; }, seed);
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(HERE + '/fake-firestore.js', 'utf8') }));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(HERE + '/fake-app.js', 'utf8') }));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(HERE + '/fake-storage.js', 'utf8') }));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js', r => r.fulfill({ contentType: 'text/javascript', body: "export const getFunctions=()=>({});export const httpsCallable=(f,name)=>async data=>{(window.__fnCalls=window.__fnCalls||[]).push([name,data]);if(window.__fnHandler)return window.__fnHandler(name,data);return {data:{}};};" }));
  await page.route('https://cdn.tailwindcss.com/**', r => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.route('https://script.google.com/**', r => r.fulfill({ status: 500, body: '' }));
  await page.goto('http://localhost:8731/index.html');
  await page.waitForFunction(() => typeof window.inventoryBatchGuard === 'function', null, { timeout: 15000 });
  await page.waitForTimeout(500);
  const msg = () => page.evaluate(() => document.getElementById('msgModal').classList.contains('hidden') ? '' : document.getElementById('msgText').innerText);
  const closeMsg = () => page.evaluate(() => document.getElementById('msgModal').classList.add('hidden'));
  const state = () => page.evaluate(() => ({ date: document.getElementById('datePicker').value, disabled: document.getElementById('datePicker').disabled,
    hint: document.getElementById('inventoryDateLockHint').hidden ? '' : document.getElementById('inventoryDateLockHint').textContent,
    hotelOpen: !document.getElementById('hotelView').classList.contains('hidden') }));

  await page.evaluate(() => goToHotel('驛館'));
  let s = await state();
  check(s.hotelOpen && s.date === '2026-12-02' && s.disabled && !!s.hint, `驛館 房務 opens on 12/02 locked: ${JSON.stringify(s)}`);
  await page.evaluate(() => changeDept('法餐'));
  s = await state(); check(s.date === '2026-12-03' && s.disabled, `驛館 法餐 own batch 12/03: ${JSON.stringify(s)}`);
  await page.evaluate(() => changeDept('房務'));
  // Signature happens elsewhere: the cloud function moves 驛館 to 12/04.
  await page.evaluate(() => window.__fs.set('inventory_config/open_dates', { ...window.__fs.get('inventory_config/open_dates'), batches: { ...window.__fs.get('inventory_config/open_dates').batches, '驛館': { openDate: '2026-12-04', key: '驛館', department: '' } } }));
  await page.waitForTimeout(300);
  s = await state(); check(s.date === '2026-12-04', `open hotel follows the new open date live: ${s.date}`);
  check((await msg()).includes('2026-12-04'), 'staff are told the next batch opened');
  await closeMsg(); await page.evaluate(() => goHome());

  await page.evaluate(() => goToHotel('喜達絲'));
  s = await state(); check(s.date === '2026-12-02' && s.disabled, `喜達絲 uses the same rule: ${JSON.stringify(s)}`);
  await page.evaluate(() => goHome());

  await page.evaluate(() => goToHotel('禾寓'));
  s = await state(); check(!s.hotelOpen && (await msg()).includes('尚未設定開放單據日期'), 'hotel without an open date does not open');
  await closeMsg();

  await page.evaluate(() => goToHotel('H2O'));
  await page.evaluate(() => changeDept('制服'));
  s = await state(); check(!s.disabled && !s.hint, `H2O uniform keeps a free date: ${JSON.stringify(s)}`);
  await page.evaluate(() => goHome());

  // 本日無收回
  await page.evaluate(() => goToHotel('喜達絲'));
  check(await page.evaluate(() => !document.getElementById('noPickupBtn').hidden), '本日無收回 button shows for a locked batch');
  await page.evaluate(() => { window.__fnCalls = []; askNoPickup(); });
  let dlg = await page.evaluate(() => ({ open: !document.getElementById('noPickupModal').classList.contains('hidden'), text: document.getElementById('noPickupText').innerText,
    ok: document.getElementById('noPickupOk').className, cancel: document.getElementById('noPickupCancel').className }));
  check(dlg.open && dlg.text.includes('2026-12-02') && dlg.text.includes('不用簽名') && dlg.ok.includes('min-h-[56px]') && dlg.cancel.includes('min-h-[56px]'), 'confirm dialog names the date, big tap targets: ' + JSON.stringify(dlg));
  await page.evaluate(() => closeNoPickup());
  check((await page.evaluate(() => window.__fnCalls.filter(c => c[0] === 'inventoryOpenDateNoPickup').length)) === 0, 'cancel sends nothing');
  // a typed quantity on this date blocks the button before anything is sent
  await page.evaluate(() => { userInputs['2026-12-02'] = userInputs['2026-12-02'] || {}; userInputs['2026-12-02'][currentHotelName] = { 床單: { count: '3' } }; askNoPickup(); });
  check(!(await page.evaluate(() => !document.getElementById('noPickupModal').classList.contains('hidden'))) && (await msg()).includes('已經填了數量'), 'typed quantity blocks 本日無收回');
  await closeMsg();
  await page.evaluate(() => { delete userInputs['2026-12-02'][currentHotelName]; });
  // confirm: the server call carries batch id and date; the page follows the new open date
  await page.evaluate(() => { window.__fnHandler = (name, data) => { if (name !== 'inventoryOpenDateNoPickup') return { data: {} };
    const cur = window.__fs.get('inventory_config/open_dates'); cur.batches[data.batchId] = { ...cur.batches[data.batchId], openDate: '2026-12-03', openSetBy: 'no-pickup', noPickupDate: data.date }; window.__fs.set('inventory_config/open_dates', cur); return { data: { changed: true } }; }; askNoPickup(); });
  await page.evaluate(() => confirmNoPickup());
  await page.waitForTimeout(400);
  const call = await page.evaluate(() => window.__fnCalls.find(c => c[0] === 'inventoryOpenDateNoPickup'));
  check(call && call[1].batchId === '喜達絲' && call[1].date === '2026-12-02', 'server call has batch and date: ' + JSON.stringify(call));
  s = await state(); check(s.date === '2026-12-03', 'page opens the next date after 本日無收回: ' + s.date);
  check((await msg()).includes('已標示 2026-12-02 無收回') && (await msg()).includes('2026-12-03'), 'staff see what happened: ' + (await msg()));
  await closeMsg();
  // a refusal from the server is shown in plain words
  await page.evaluate(() => { window.__fnHandler = () => { const e = new Error('2026-12-03 已經填了數量，不能標示無收回。'); throw e; }; askNoPickup(); });
  await page.evaluate(() => confirmNoPickup());
  await page.waitForTimeout(300);
  check((await msg()).includes('已經填了數量'), 'server refusal reaches the staff: ' + (await msg()));
  await closeMsg();
  await page.evaluate(() => { window.__fnHandler = null; goHome(); });
  await page.evaluate(() => goToHotel('H2O'));
  await page.evaluate(() => changeDept('制服'));
  check(await page.evaluate(() => document.getElementById('noPickupBtn').hidden), 'no button for an exempt uniform');
  await page.evaluate(() => goHome());

  const guard = (date, hotel) => page.evaluate(async ([date, hotel]) => {
    try { await window.__fs.runTransaction({}, async tx => { const commit = await window.inventoryBatchGuard(tx, date, hotel); commit(); }); return 'ok'; }
    catch (e) { return e.message; } }, [date, hotel]);
  check(await guard('2026-12-02', '喜達絲') === 'ok', 'save on the open date is accepted');
  check(!!(await page.evaluate(() => window.__fs.get('inventory_batch_states/喜達絲').openStartedAt)), 'first save marks the batch as started');
  check((await guard('2026-12-01', '喜達絲')).includes('只能填寫 2026-12-02'), 'save on another date is refused');
  check((await guard('2026-12-01', '禾寓')).includes('尚未設定'), 'save without an open date is refused');
  check(await guard('2026-11-20', 'H2O 制服') === 'ok', 'exempt uniform saves on any date');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 5)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
