// 盤點後台刪除特處辦公室送出的盤點數量：特處退回辦公室、還沒送出。node tests/special-unsend-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8741);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const sent = (qty, extra = {}) => ({ hotel: '巨蛋', receivedDate: '2026-12-17', item: '特處床裙', qty, status: '已送出', sentAt: '2026-12-18T09:00:00.000Z', officeSignature: 'sig',
  shipDate: '2026-12-19', shipRule: '收件後的下一個收送日', officeCheckedAt: '2026-12-18T09:00:00.000Z', foldedQty: qty, round: 1, deleted: false,
  history: [{ type: 'sent', time: '2026-12-18T09:00:00.000Z', qty, round: 1 }], ...extra });
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, {
    'inventory_config/master_template': { items: [{ hotel: '巨蛋 特處', baseName: '巨蛋', deptName: '特處', item: '特處床裙' }] },
    'inventory_records/2026-12-19_巨蛋 特處_特處床裙': { date: '2026-12-19', hotel: '巨蛋 特處', item: '特處床裙', count: '3', specialSourceIds: ['a', 'b', 'c'] },
    'special_items/a': sent(1, { foldedQty: 2, officeQtyFlag: true, officeReceived: 1 }),
    'special_items/b': sent(2),
    'special_items/c': { ...sent(1), status: '重工中', sentAt: '' },
    'inventory_records/2026-12-19_巨蛋 房務_浴巾': { date: '2026-12-19', hotel: '巨蛋 房務', item: '浴巾', count: '5' } });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.goto('http://localhost:8741/boss_admin.html');
  await page.waitForFunction(() => typeof window.deleteRecord === 'function', null, { timeout: 15000 });
  const del = async id => {
    const done = page.evaluate(id => window.deleteRecord('inventory_records', id, null), id);
    await page.waitForSelector('#customModal:not(.hidden) #modalOk', { timeout: 5000 });
    const message = await page.evaluate(() => document.getElementById('modalBody').innerText);
    await page.click('#modalOk'); await done; await page.waitForTimeout(200);
    return message;
  };
  const message = await del('2026-12-19_巨蛋 特處_特處床裙');
  check(message.includes('退回特處辦公室') && message.includes('3 筆特處品項'), 'the confirmation says the 特處 items go back to the office: ' + message.replace(/\n/g, ' '));
  const after = await page.evaluate(() => ({ record: window.__fs.get('inventory_records/2026-12-19_巨蛋 特處_特處床裙'),
    a: window.__fs.get('special_items/a'), b: window.__fs.get('special_items/b'), c: window.__fs.get('special_items/c') }));
  check(after.record === undefined, 'the inventory record is deleted');
  check(after.a.status === '已簽名' && after.a.qty === 2 && !after.a.sentAt && !after.a.officeSignature && !after.a.shipDate && after.a.history.at(-1).type === 'unsent',
    'a sent item returns to the office unsent, with the folded quantity: ' + JSON.stringify({ s: after.a.status, q: after.a.qty }));
  check(after.b.status === '已簽名' && after.b.qty === 2, 'every sent source item returns');
  check(after.c.status === '重工中', 'an item no longer sent is left alone');
  const plain = await del('2026-12-19_巨蛋 房務_浴巾');
  check(!plain.includes('特處') && await page.evaluate(() => window.__fs.get('inventory_records/2026-12-19_巨蛋 房務_浴巾') === undefined), 'a normal inventory record deletes as before');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
