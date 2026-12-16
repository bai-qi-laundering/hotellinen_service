// 特處洗滌只簽名收下，不能改數量。node tests/special-wash-sign-only-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : p.endsWith('.css') ? 'text/css' : 'text/html' }); res.end(b); }); }).listen(8740);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const item = (id, name, qty) => ({ hotel: '好六', receivedDate: '2026-12-16', item: name, qty, expectedQty: qty, source: '簽收單', createdAt: '2026-12-16T01:00:00.000Z', round: 1, status: '待洗滌',
  history: [{ type: 'created', time: '2026-12-16T01:00:00.000Z', qty, round: 1 }], washSignature: '', washSignedAt: '', spreadSignature: '', spreadSignedAt: '', discrepancyOpen: false, discrepancyAckAt: '',
  foldSignature: '', foldSignedAt: '', shipDate: '', shipRule: '', officeName: name, officeSignature: '', sentAt: '', unknown: false, entryId: 'e1', splitOf: '', deleted: false, deletedAt: '', edits: [],
  lineUserId: '', lineDisplayName: '', lineMessageId: '' });
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 420, height: 900 } }); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, {
    'inventory_config/master_template': { items: [{ hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '特處床單' }], deliverySchedules: [] },
    'special_items/a': item('a', '特處床單', 2), 'special_items/b': item('b', '特處被套', 3) });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js', stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', stub(F + '/fake-storage.js'));
  await page.goto('http://localhost:8740/special.html?dept=wash');
  await page.waitForSelector('[data-action="open-wash"]', { timeout: 15000 });
  await page.click('[data-action="open-wash"]');
  await page.waitForSelector('#foldCanvas');
  const popup = await page.evaluate(() => ({ text: document.getElementById('popupActions').innerText, steppers: document.querySelectorAll('[data-action="wash-step"]').length,
    qty: [...document.querySelectorAll('[data-wash-qty]')].map(el => el.textContent) }));
  check(popup.steppers === 0 && !popup.text.includes('實點'), 'no 實點 counter in the wash popup');
  check(JSON.stringify(popup.qty) === JSON.stringify(['2', '3']) || JSON.stringify(popup.qty) === JSON.stringify(['3', '2']), 'quantities are shown as sent: ' + JSON.stringify(popup.qty));
  const box = await page.locator('#foldCanvas').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 120, box.y + 60, { steps: 8 }); await page.mouse.move(box.x + 200, box.y + 30, { steps: 8 }); await page.mouse.up();
  await page.click('[data-action="confirm-wash"]');
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => ['a', 'b'].map(id => window.__fs.get('special_items/' + id)).map(d => ({ status: d.status, qty: d.qty, discrepancy: d.discrepancyOpen, signed: !!d.washSignature })));
  check(after.every(d => d.signed && d.discrepancy === false && d.status !== '待洗滌' && d.status !== '數量不符'), 'signing moves both on with no discrepancy: ' + JSON.stringify(after));
  check(after[0].qty === 2 && after[1].qty === 3, 'quantities are unchanged');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
