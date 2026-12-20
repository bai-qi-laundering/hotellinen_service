// 花季Ａ館的特處要寫進花季Ａ館，不能併進花季特處。node tests/flower-branch-special-link-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8742);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const rows = [['花季Ａ館', '房務', '床單'], ['花季Ａ館', '特處', '特處床單'], ['花季Ｃ館', '房務', '床單'], ['花季', '餐廳', '口布'], ['花季', '特處', '特處床單'], ['日航', '房務', '床單'], ['日航休閒中心', '特處', '特處浴巾'], ['好六', '特處', '特處床單']]
  .map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + (deptName === '房務' ? '' : ' ' + deptName) }));
(async () => {
  const browser = await chromium.launch(); const errors = [];
  const open = async hotel => {
    const page = await browser.newPage(); page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, sendwashSettings: [], deliverySchedules: [] } });
    await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
    const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
    await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
    await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
    await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', stub(F + '/fake-storage.js'));
    await page.goto('http://localhost:8742/logistics.html?hotel=' + encodeURIComponent(hotel));
    await page.waitForFunction(() => document.querySelectorAll('#sendwashLinks a').length > 0, null, { timeout: 15000 }).catch(() => {});
    const links = await page.evaluate(() => [...document.querySelectorAll('#sendwashLinks a')].map(a => { const u = new URL(a.href); return a.textContent + ' → ' + u.searchParams.get('hotel') + '/' + u.searchParams.get('department'); }));
    await page.close(); return links;
  };
  const flower = await open('花季A館');
  check(flower.includes('填寫送洗對點單｜A館 特處 → 花季Ａ館/特處'), 'A館 has its own 特處 link that writes to 花季Ａ館: ' + JSON.stringify(flower));
  check(!flower.some(l => l.includes('→ 花季/特處')), '花季 itself shows no 特處 link: all 特處 goes to the branch');
  check(!flower.some(l => l.includes('Ｃ館')), 'C館 has no 特處 in the template, so no link');
  const solo = await open('好六');
  check(solo.includes('填寫送洗對點單｜特處 → 好六/特處'), 'a hotel without branches keeps its 特處 link: ' + JSON.stringify(solo));
  const nikko = await open('日航');
  check(nikko.filter(l => l.includes('日航休閒中心')).length === 1, '日航休閒中心 特處 is not listed twice: ' + JSON.stringify(nikko));
  check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 3)));
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
