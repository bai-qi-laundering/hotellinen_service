// 用模擬的 Firebase 在瀏覽器跑老闆頁「盤點開放日期」：node tests/open-date-browser/boss.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const HERE = __dirname, ROOT = path.join(HERE, '..', '..');
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); });
}).listen(8732);
const items = [['驛館 房務','驛館','房務','床單'],['驛館 餐廳','驛館','餐廳','口布'],['禾寓','禾寓','房務','床單'],
  ['良一 房務','良一','房務','床單'],['良西 房務','良西','房務','床單'],['文一 房務','文一','房務','床單'],['日航 房務','日航','房務','床單']].map(([hotel,baseName,deptName,item])=>({hotel,baseName,deptName,item}));
const seed = {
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
  await page.goto('http://localhost:8732/boss_admin.html');
  await page.waitForFunction(() => typeof window.loadOpenDates === 'function', null, { timeout: 15000 });
  await page.evaluate(() => { document.getElementById('openDatesPanel').hidden = false; return loadOpenDates(); });
  const text = await page.evaluate(() => document.getElementById('openDatesOutput').innerText);
  check(text.includes('驛館') && text.includes('2026-12-02') && text.includes('禾寓') && text.includes('未設定') && text.includes('盤點部門：驛館 房務'), 'panel lists batches incl. unset hotel');
  const idx = await page.evaluate(() => [...document.querySelectorAll('#openDatesOutput tbody tr')].findIndex(r => r.innerText.startsWith('驛館')));
  const change = (name, date) => page.evaluate(([name, date]) => { const i = [...document.querySelectorAll('#openDatesOutput tbody tr')].findIndex(r => r.innerText.startsWith(name)); document.getElementById('openDateInput' + i).value = date; return changeOpenDate(i); }, [name, date]);
  const moveQuestion = (async () => answer(true))();
  await page.evaluate(i => { document.getElementById('openDateInput' + i).value = '2026-12-03'; return changeOpenDate(i); }, idx);
  const asked = await moveQuestion;
  check(asked.includes('2026-12-02') && asked.includes('2026-12-03') && asked.includes('取消'), 'staff are asked before records are moved: ' + JSON.stringify(asked));
  const st = await page.evaluate(() => ({ sum: window.__fs.get('inventory_config/open_dates').batches['驛館'], state: window.__fs.get('inventory_batch_states/驛館'),
    keys: [...window.__fs.store.keys()].filter(k => k.startsWith('inventory_records/') || k.startsWith('logistics_records/')) }));
  check(st.sum.openDate === '2026-12-03' && st.sum.openSetBy === 'boss' && st.state.openDate === '2026-12-03', 'open date changed in summary and state');
  check(st.keys.includes('inventory_records/2026-12-03_驛館 房務_床單') && st.keys.includes('inventory_records/2026-12-03_驛館 餐廳_口布') && !st.keys.some(k => k.includes('2026-12-02_驛館 ')), 'quantities moved to the new date ' + JSON.stringify(st.keys));
  check(st.keys.includes('logistics_records/2026-12-03_驛館_房務'), 'receipt items moved too');
  const has = path => page.evaluate(p => window.__fs.get(p) !== undefined, path);
  const openOf = id => page.evaluate(i => window.__fs.get('inventory_config/open_dates').batches[i].openDate, id);

  // all-zero sheet: no question, the zero stays on its original date
  await change('良一', '2026-12-05');
  check(!(await modalOpen()), 'all-zero sheet does not ask');
  check(await openOf('良一') === '2026-12-05' && await has('inventory_records/2026-12-02_良一 房務_床單') && !(await has('inventory_records/2026-12-05_良一 房務_床單')), 'all-zero sheet stays on the original date while the open date moves');

  // answer 取消: only the date changes
  let q = answer(false); await change('良西', '2026-12-05'); await q;
  check(await openOf('良西') === '2026-12-05' && await has('inventory_records/2026-12-02_良西 房務_床單') && !(await has('inventory_records/2026-12-05_良西 房務_床單')), '取消 keeps quantities on the old date');

  // target already has data: refused, nothing changes
  dialogs.length = 0;
  q = answer(true); await change('文一', '2026-12-03'); await q;
  check(await openOf('文一') === '2026-12-02' && (await page.evaluate(() => window.__fs.get('inventory_records/2026-12-03_文一 房務_床單').count)) === '9' && await has('inventory_records/2026-12-02_文一 房務_床單'), 'existing data on the target date is never overwritten');
  check(dialogs.some(d => d.includes('不會被蓋掉') && d.includes('沒有改動')), 'clear refusal message: ' + JSON.stringify(dialogs.slice(-1)));

  // signed old receipt: refused so the signature stays with its items
  dialogs.length = 0;
  q = answer(true); await change('日航', '2026-12-05'); await q;
  const signedReceipt = await page.evaluate(() => window.__fs.get('logistics_records/2026-12-02_日航_房務'));
  check(await openOf('日航') === '2026-12-02' && signedReceipt.items.length === 1 && signedReceipt.clientSig === 'sig' && !(await has('logistics_records/2026-12-05_日航_房務')), 'a signed receipt keeps its signature and items');
  check(dialogs.some(d => d.includes('已經簽收')), 'signed receipt refusal message: ' + JSON.stringify(dialogs.slice(-1)));

  const idx2 = await page.evaluate(() => [...document.querySelectorAll('#openDatesOutput tbody tr')].findIndex(r => r.innerText.startsWith('禾寓')));
  await page.evaluate(i => { document.getElementById('openDateInput' + i).value = '2026-12-05'; return changeOpenDate(i); }, idx2);
  check(await page.evaluate(() => window.__fs.get('inventory_config/open_dates').batches['禾寓']?.openDate) === '2026-12-05', 'unset hotel can be given an open date');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
