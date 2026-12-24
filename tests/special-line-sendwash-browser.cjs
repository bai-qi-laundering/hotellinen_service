// LINE 送的特處單出現在送洗對點單，只能修改、不能再送一批，也不進盤點。node tests/special-line-sendwash-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const gas = (() => { const sb = { module: { exports: {} }, console }; vm.createContext(sb); vm.runInContext(fs.readFileSync(path.join(ROOT, 'line-webhook/Parser.gs'), 'utf8'), sb); return sb.module.exports; })();
const entry = gas.parseSpecialEntry('好六一條床單兩條被套', { hotels: ['好六'], receivedDate: '2026-12-13' });
const meta = { time: '2026-12-13T02:00:00.000Z', userId: 'U1', displayName: '王', messageId: 'm1' };
const record = JSON.parse(JSON.stringify(gas.buildLineSendwashRecord(entry, meta)));
const docs = JSON.parse(JSON.stringify(gas.buildLineDocs(entry, meta)));
const seed = { 'inventory_config/master_template': { items: [
  { hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '床單' }, { hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '被套' },
  { hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '足巾' }], sendwashSettings: [], deliverySchedules: [] } };
seed[`sendwash_records/${record.id}`] = (({ id, ...rest }) => rest)(record);
for (const d of docs) seed[`special_items/${d.id}`] = (({ id, ...rest }) => rest)(d);
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8738);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); }); page.on('requestfailed', r => errors.push('failed: ' + r.url())); page.on('response', r => { if (r.status() >= 400 && r.url().startsWith('http://localhost')) errors.push(r.status() + ' ' + r.url()); }); page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });
  await page.addInitScript(s => { window.__seed = s; }, seed);
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.clock.setFixedTime(new Date('2026-12-13T04:00:00Z'));
  await page.goto('http://localhost:8738/sendwash.html?hotel=' + encodeURIComponent('好六') + '&department=' + encodeURIComponent('特處'));
  await page.waitForFunction(() => document.querySelector('#items input'), null, { timeout: 15000 }).catch(async () => { console.log('DEBUG', JSON.stringify(await page.evaluate(() => ({ items: document.getElementById('items').textContent, msg: document.getElementById('message').textContent }))), JSON.stringify(errors)); throw new Error('form not shown'); });
  await page.waitForTimeout(300);
  const form = await page.evaluate(() => ({ dept: document.getElementById('department').value, submit: document.getElementById('submit').textContent,
    message: document.getElementById('message').textContent,
    rows: [...document.querySelectorAll('#items label')].map(l => l.textContent + '=' + (l.querySelector('input')?.value ?? '')) }));
  check(form.dept === '特處', 'the 特處 department is available without spreadsheet rows');
  check(form.rows.some(r => r.includes('特處床單') && r.endsWith('=1')) && form.rows.some(r => r.includes('特處被套') && r.endsWith('=2')) && form.rows.length === 3,
    'LINE quantities appear once per item on the sheet: ' + JSON.stringify(form.rows));
  check(form.submit === '修改送洗對點單' && form.message.includes('（LINE）') && form.message.includes('一天只能送一張'), 'sheet says it was sent by LINE and can only be modified: ' + form.message);
  // Mark 床單 as already washed: modifying must not touch it.
  await page.evaluate(() => { const d = window.__fs.get('special_items/sp_receipt_2026-12-13_好六_特處床單'); window.__fs.set('special_items/sp_receipt_2026-12-13_好六_特處床單', { ...d, status: '待撐開', washSignedAt: 't' }); });
  const idx = form.rows.findIndex(r => r.includes('特處被套'));
  await page.fill(`#qty${idx}`, '3');
  await page.fill(`#qty${form.rows.findIndex(r => r.includes('特處床單'))}`, '5');
  await page.click('#submit');
  await page.waitForFunction(() => /特處|已送出/.test(document.getElementById('message').textContent) && !document.getElementById('submit').disabled, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  const after = await page.evaluate(id => ({ rec: window.__fs.get('sendwash_records/' + id), keys: [...window.__fs.store.keys()].filter(k => k.startsWith('special_items/')),
    sheet: window.__fs.get('special_items/sp_receipt_2026-12-13_好六_特處被套'), washed: window.__fs.get('special_items/sp_receipt_2026-12-13_好六_特處床單'),
    message: document.getElementById('message').textContent }), record.id);
  check(dialogs.length === 0, 'no "send again" confirmation: ' + JSON.stringify(dialogs));
  check(after.rec.revision === 2 && after.rec.inventoryHotel === '' && after.rec.items.find(i => i.item === '特處被套').quantity === '3', 'the same sheet is modified and stays out of inventory: ' + JSON.stringify(after.rec.items));
  check(after.keys.length === 3 && after.keys.filter(k => k.includes('__resend_add-')).length === 1, 'no new batch; only the extra 床單 for the item already being washed: ' + JSON.stringify(after.keys));
  check(after.sheet.qty === 3, 'the 特處 item not yet washed follows the change');
  check(after.washed.qty === 1 && after.message.includes('特處床單 4 件'), 'an item already being washed keeps its 1 and the extra 4 go to washing: ' + after.message);
  // 填寫紀錄
  await page.evaluate(() => { document.getElementById('tabReconcile').click(); });
  await page.evaluate(() => { document.getElementById('reconStartDate').value = '2026-12-13'; document.getElementById('reconEndDate').value = '2026-12-13'; document.getElementById('btnRunReconcile').click(); });
  await page.waitForTimeout(800);
  const recon = await page.evaluate(() => document.getElementById('reconResult').textContent);
  check(recon.includes('特處被套') && recon.includes('3'), '填寫紀錄 shows the day with the modified quantity');
  // 未回：床單已在撐開（5→實際 1 件）、被套 3 件待洗滌；再放一件已送出的，不算。
  await page.evaluate(() => { window.__fs.set('special_items/done', { hotel: '好六', receivedDate: '2026-12-13', item: '特處足巾', qty: 4, status: '已送出' }); });
  await page.evaluate(() => { document.getElementById('btnRunReconcile').click(); });
  await page.waitForTimeout(800);
  const out = await page.evaluate(() => ({
    card: [...document.querySelectorAll('.recon-card')].find(c => c.textContent.includes('特處未回件數'))?.querySelector('.num')?.textContent,
    rows: [...document.querySelectorAll('table[data-outstanding] tbody tr')].map(tr => [...tr.cells].map(td => td.textContent)),
    daily: document.querySelector('.daily-outstanding')?.textContent || '' }));
  check(out.card === '8', '特處未回件數 card counts items not yet sent back: ' + out.card);
  check(JSON.stringify(out.rows) === JSON.stringify([['特處床單', '5', '5'], ['特處被套', '3', '3']]), 'outstanding table by item and day: ' + JSON.stringify(out.rows));
  check(out.daily.includes('特處床單 5（撐開 1、洗滌 4）') && out.daily.includes('特處被套 3（洗滌 3）') && !out.daily.includes('足巾'), 'the day card lists where the items are: ' + out.daily);
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
