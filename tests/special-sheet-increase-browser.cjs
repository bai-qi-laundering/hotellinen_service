// 對點單改多了、但品項已開始洗滌：多的件數補送到洗滌部；改少了不自動扣。node tests/special-sheet-increase-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8743);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const date = '2026-12-22', id = encodeURIComponent(JSON.stringify(['驛館', '特處', date]));
const special = (item, qty, status, extra = {}) => ({ hotel: '驛館', receivedDate: date, item, qty, expectedQty: qty, source: '簽收單', createdAt: '2026-12-22T01:00:00.000Z', round: 1, status,
  history: [{ type: 'created', time: '2026-12-22T01:00:00.000Z', qty, round: 1 }], washSignature: status === '待洗滌' ? '' : 'w', washSignedAt: status === '待洗滌' ? '' : 't',
  spreadSignature: '', spreadSignedAt: '', discrepancyOpen: false, discrepancyAckAt: '', foldSignature: '', foldSignedAt: '', shipDate: '', shipRule: '', officeName: item, officeSignature: '',
  sentAt: '', unknown: false, entryId: `en_receipt_${date}_驛館`, splitOf: '', deleted: false, deletedAt: '', edits: [], lineUserId: '', lineDisplayName: '', lineMessageId: '', ...extra });
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  await page.addInitScript(s => { window.__seed = s; }, {
    'inventory_config/master_template': { items: ['特處床單', '特處被套'].map(item => ({ hotel: '驛館 特處', baseName: '驛館', deptName: '特處', item })), sendwashSettings: [], deliverySchedules: [] },
    [`sendwash_records/${id}`]: { hotel: '驛館', department: '特處', inventoryHotel: '', sourceDate: date, targetDate: '', items: [{ item: '特處床單', quantity: '3', unit: '件' }, { item: '特處被套', quantity: '2', unit: '件' }], notes: {}, noSendwash: false, revision: 2, submittedAt: '2026-12-24T01:47:00.000Z' },
    [`special_items/sp_receipt_${date}_驛館_特處床單`]: special('特處床單', 1, '待撐開'),
    [`special_items/sp_receipt_${date}_驛館_特處被套`]: special('特處被套', 2, '待摺疊') });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.clock.setFixedTime(new Date('2026-12-24T04:00:00Z'));
  await page.goto('http://localhost:8743/sendwash.html?hotel=' + encodeURIComponent('驛館') + '&department=' + encodeURIComponent('特處') + '&mode=reconcile');
  const reconcile = async () => { await page.evaluate(d => { document.getElementById('reconStartDate').value = d; document.getElementById('reconEndDate').value = d; document.getElementById('btnRunReconcile').click(); }, date); await page.waitForTimeout(800);
    return page.evaluate(() => ({ warn: document.querySelector('.daily-mismatch')?.textContent || '', pending: document.querySelector('.daily-outstanding')?.textContent || '' })); };
  await page.waitForFunction(() => document.getElementById('btnRunReconcile'), null, { timeout: 15000 });
  const before = await reconcile();
  check(before.warn.includes('特處床單 對點單 3、特處 1') && before.warn.includes('再送出一次'), 'the history warns that the sheet says 3 but 特處 has 1: ' + before.warn);
  // 修改該日數量 → 原數量再送出一次
  await page.evaluate(() => document.querySelector('.btn-edit').click());
  await page.waitForFunction(() => document.querySelector('#items input'), null, { timeout: 10000 });
  await page.waitForTimeout(300);
  await page.click('#submit');
  await page.waitForFunction(() => /洗滌部/.test(document.getElementById('message').textContent), null, { timeout: 10000 });
  const message = await page.evaluate(() => document.getElementById('message').textContent);
  check(message.includes('特處床單 2 件'), 'resubmitting sends the missing 2 to washing: ' + message.replace(/\n/g, ' '));
  const docs = await page.evaluate(() => [...window.__fs.store.entries()].filter(([k, v]) => k.startsWith('special_items/') && v.item === '特處床單').map(([k, v]) => ({ id: k, qty: v.qty, status: v.status })));
  check(docs.length === 2 && docs.some(d => d.qty === 1 && d.status === '待撐開') && docs.some(d => d.qty === 2 && d.status === '待洗滌'), 'the 1 in 撐開 stays and a new 2 goes to washing: ' + JSON.stringify(docs));
  check(await page.evaluate(() => [...window.__fs.store.entries()].filter(([k, v]) => k.startsWith('special_items/') && v.item === '特處被套').length) === 1, 'items that match are not duplicated');
  await page.evaluate(() => document.getElementById('tabReconcile').click());
  const after = await reconcile();
  check(after.warn === '' && after.pending.includes('特處床單 3（撐開 1、洗滌 2）'), 'the warning is gone and 未回 shows all 3: ' + after.pending);
  // 再送一次不會重複補
  await page.evaluate(() => document.querySelector('.btn-edit').click());
  await page.waitForFunction(() => document.querySelector('#items input'), null, { timeout: 10000 }); await page.waitForTimeout(300);
  await page.click('#submit'); await page.waitForTimeout(1500);
  check(await page.evaluate(() => [...window.__fs.store.entries()].filter(([k, v]) => k.startsWith('special_items/') && v.item === '特處床單').length) === 2, 'submitting again does not add more');
  // 改少：不自動扣
  const bedIndex = await page.evaluate(() => [...document.querySelectorAll('#items label')].findIndex(l => l.textContent.includes('特處床單')));
  await page.fill(`#qty${bedIndex}`, '1'); await page.click('#submit');
  await page.waitForFunction(() => /改少了/.test(document.getElementById('message').textContent), null, { timeout: 10000 });
  check(await page.evaluate(() => [...window.__fs.store.entries()].filter(([k, v]) => k.startsWith('special_items/') && v.item === '特處床單' && !v.deleted).reduce((s, [, v]) => s + v.qty, 0)) === 3, 'lowering the sheet does not remove 特處 items in progress and says so');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
