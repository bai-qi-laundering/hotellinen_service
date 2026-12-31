// 巨蛋一般併進巨蛋：巨蛋簽收單多一張「一般處理」，舊的巨蛋一般連結也開到巨蛋。node tests/dome-general-merge-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8746);
const rows = [['巨蛋','房務','床單'],['巨蛋','特處','特處床單'],['巨蛋一般','一般處理','床單'],['巨蛋一般','一般處理','被套']].map(([baseName,deptName,item]) => ({ baseName, deptName, item, hotel: baseName + ' ' + deptName }));
const date = '2026-12-31';
(async () => {
  const browser = await chromium.launch();
  for (const hotel of ['巨蛋', '巨蛋一般']) {
    const page = await browser.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: rows, sendwashSettings: [], deliverySchedules: [] },
      [`inventory_records/${date}_巨蛋 房務_床單`]: { date, hotel: '巨蛋 房務', item: '床單', count: '10' },
      [`inventory_records/${date}_巨蛋一般 一般處理_床單`]: { date, hotel: '巨蛋一般 一般處理', item: '床單', count: '3' },
      [`logistics_records/${date}_巨蛋一般_一般處理`]: { date, hotelKeyword: '巨蛋一般', deptName: '一般處理', items: [{ itemName: '床單', originalQty: '3', actualQty: '3' }] } });
    await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
    const stub = f => r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(f, 'utf8') });
    await page.route(/gstatic\.com\/firebasejs\/10\.13\.0\/firebase-firestore(-lite)?\.js/, stub(F + '/fake-firestore.js'));
    await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js', stub(F + '/fake-app.js'));
    await page.route('https://www.gstatic.com/firebasejs/10.13.0/firebase-storage.js', stub(F + '/fake-storage.js'));
    await page.goto(`http://localhost:8746/logistics.html?hotel=${encodeURIComponent(hotel)}&date=${date}`);
    await page.waitForTimeout(3000);
    const text = await page.evaluate(() => (document.getElementById('hotelTitle')?.innerText || '') + ' || ' + (document.getElementById('departmentsContainer')?.innerText || '').replace(/\s+/g, ' ').slice(0, 400));
    const ok = text.startsWith('巨蛋 點交') && text.includes('房務 床單 盤點出貨 10') && text.includes('一般處理 床單 盤點出貨 3') && !errors.length;
    console.log((ok ? 'PASS ' : 'FAIL ') + hotel + ' link shows 巨蛋 with 房務 and 一般處理: ' + text.slice(0, 120) + (errors.length ? ' ERR ' + errors[0] : ''));
    if (!ok) process.exitCode = 1;
    await page.close();
  }
  await browser.close(); server.close();
})();
