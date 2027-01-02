// 巨蛋簽收單：試算表把對點設定寫在巨蛋一般名下，巨蛋簽收單要有「一般處理」對點單入口。node tests/dome-general-sendwash-link-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8751);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const rows = [['巨蛋','房務','床單'],['巨蛋','回洗','床單'],['巨蛋一般','一般處理','床單'],['巨蛋一般','一般處理','被套']].map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + ' ' + deptName }));
(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, sendwashSettings: [{ hotel: '巨蛋一般', department: '一般處理', inventoryHotel: '巨蛋一般 一般處理', item: '床單', unit: '件' }, { hotel: '巨蛋一般', department: '一般處理', inventoryHotel: '巨蛋一般 一般處理', item: '被套', unit: '件' }, { hotel: '巨蛋', department: '回洗', inventoryHotel: '巨蛋 回洗', item: '床單', unit: '件' }], deliverySchedules: [] } });
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
  await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
  await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', stub(F + '/fake-storage.js'));
  await page.goto('http://localhost:8751/logistics.html?hotel=' + encodeURIComponent('巨蛋') + '&date=2027-01-02');
  await page.waitForTimeout(3000);
  const links = await page.evaluate(() => [...document.querySelectorAll('#sendwashLinks a')].map(a => ({ text: a.textContent.trim(), hotel: new URL(a.href).searchParams.get('hotel'), dept: new URL(a.href).searchParams.get('department') })));
  check(links.filter(l => l.hotel === '巨蛋一般').length === 1 && links.some(l => l.text === '填寫送洗對點單｜巨蛋一般' && l.hotel === '巨蛋一般' && l.dept === '一般處理'), '巨蛋 receipt has one 巨蛋一般 sendwash link that opens 巨蛋一般: ' + JSON.stringify(links));
  check(links.some(l => l.text === '填寫送洗對點單｜回洗' && l.hotel === '巨蛋'), '巨蛋 own 回洗 link stays');
  await page.goto(links.find(l => l.hotel === '巨蛋一般') ? 'http://localhost:8751/sendwash.html?hotel=' + encodeURIComponent('巨蛋一般') + '&department=' + encodeURIComponent('一般處理') : 'about:blank');
  await page.waitForTimeout(2500);
  const form = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  check(form.includes('床單') && form.includes('被套') && form.includes('送出送洗對點單'), 'the link opens the 一般處理 sheet with its items: ' + form.slice(0, 160));
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})();
