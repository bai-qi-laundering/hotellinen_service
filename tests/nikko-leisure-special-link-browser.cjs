// 日航簽收單：休閒中心的特處對點單入口要寫明「休閒中心 特處」。node tests/nikko-leisure-special-link-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8748);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const rows = [['日航','房務','床單'],['日航','制服','廚衣'],['日航','特處','特處床單'],['日航休閒中心','休閒中心','浴巾'],['日航休閒中心','特處','特處浴袍']].map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + ' ' + deptName }));
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, sendwashSettings: [], deliverySchedules: [] } });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', stub(F + '/fake-storage.js'));
  await page.goto('http://localhost:8748/logistics.html?hotel=' + encodeURIComponent('日航') + '&date=2027-01-01');
  await page.waitForTimeout(3000);
  const links = await page.evaluate(() => [...document.querySelectorAll('#sendwashLinks a')].map(a => ({ text: a.textContent.trim(), hotel: new URL(a.href).searchParams.get('hotel'), dept: new URL(a.href).searchParams.get('department') })));
  check(links.some(l => l.text === '填寫送洗對點單｜休閒中心 特處' && l.hotel === '日航休閒中心' && l.dept === '特處'), '休閒中心 特處 link is labelled and opens 日航休閒中心 特處: ' + JSON.stringify(links));
  check(links.some(l => l.text === '填寫送洗對點單｜特處' && l.hotel === '日航' && l.dept === '特處'), '日航 own 特處 link stays');
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})();
