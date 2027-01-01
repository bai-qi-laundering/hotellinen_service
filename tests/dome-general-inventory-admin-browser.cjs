// 盤點明細後台：巨蛋一般併進巨蛋後，用「巨蛋」或「巨蛋一般」都查得到舊的「巨蛋一般 一般處理」盤點，也能刪除。
// 範本兩種寫法都測：舊的（巨蛋一般｜一般處理）和新的（巨蛋｜一般處理）。node tests/dome-general-inventory-admin-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..'), F = path.join(__dirname, 'open-date-browser');
const server = http.createServer((req, res) => { const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0])); fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); }); }).listen(8750);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const mk = a => a.map(([baseName, deptName, item]) => ({ baseName, deptName, item, hotel: baseName + ' ' + deptName }));
const templates = { old: mk([['巨蛋', '房務', '床單'], ['巨蛋一般', '一般處理', '床單']]), new: mk([['巨蛋', '房務', '床單'], ['巨蛋', '一般處理', '床單']]) };
(async () => {
  const browser = await chromium.launch();
  for (const [kind, items] of Object.entries(templates)) for (const keyword of ['巨蛋', '巨蛋一般']) {
    const page = await browser.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
    await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items, deliverySchedules: [] },
      'inventory_records/2026-12-30_巨蛋一般 一般處理_床單': { date: '2026-12-30', hotel: '巨蛋一般 一般處理', item: '床單', count: '4' },
      'inventory_records/2026-12-30_巨蛋 房務_床單': { date: '2026-12-30', hotel: '巨蛋 房務', item: '床單', count: '9' } });
    for (const [name, file] of [['firestore', 'fake-firestore.js'], ['app', 'fake-app.js'], ['storage', 'fake-storage.js']])
      await page.route(`https://www.gstatic.com/firebasejs/10.13.0/firebase-${name}.js`, r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(F + '/' + file, 'utf8') }));
    await page.route(/cdn\.(tailwindcss|jsdelivr)/, r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://script.google.com/**', r => r.fulfill({ status: 500, body: '' }));
    await page.goto('http://localhost:8750/boss_admin.html');
    await page.waitForFunction(() => typeof window.loadInvData === 'function', null, { timeout: 15000 });
    await page.evaluate(k => { document.getElementById('invStartDate').value = '2026-12-29'; document.getElementById('invEndDate').value = '2026-12-31'; document.getElementById('invFetchHotel').value = k; return loadInvData(); }, keyword);
    const hotels = await page.evaluate(() => [...document.getElementById('fltInvHotel').options].map(o => o.value).filter(Boolean));
    check(hotels.includes('巨蛋一般 一般處理'), `${kind} template, search ${keyword}: 巨蛋一般 一般處理 is listed: ${hotels.join('|')}`);
    if (kind === 'new' && keyword === '巨蛋一般') {
      await page.evaluate(() => { document.getElementById('fltInvHotel').value = '巨蛋一般 一般處理'; applyInvFilters(); });
      const clicked = await page.evaluate(() => { const b = [...document.querySelectorAll('#invTableBody button')].find(x => /deleteRecord/.test(x.getAttribute('onclick') || '')); if (b) b.click(); return !!b; });
      if (await page.locator('#customModal:not(.hidden)').count()) await page.click('#modalOk');
      await page.waitForTimeout(1500);
      if (await page.locator('#customModal:not(.hidden)').count()) await page.click('#modalOk');
      await page.waitForTimeout(500);
      check(clicked && !(await page.evaluate(() => window.__fs.get('inventory_records/2026-12-30_巨蛋一般 一般處理_床單'))) && !!(await page.evaluate(() => window.__fs.get('inventory_records/2026-12-30_巨蛋 房務_床單'))), 'the old 巨蛋一般 record can be deleted; 巨蛋 房務 stays');
    }
    check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 2)));
    await page.close();
  }
  // 範本沒有的客戶，只要區間內有盤點紀錄，搜尋短名也要列出來才能刪。
  {
    const page = await browser.newPage(); const errors = [];
    page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
    await page.addInitScript(s => { window.__seed = s; }, { 'inventory_config/master_template': { items: templates.old, deliverySchedules: [] },
      'inventory_records/2026-12-30_測試館 房務_床單': { date: '2026-12-30', hotel: '測試館 房務', item: '床單', count: '2' },
      'inventory_records/2026-12-30_巨蛋 房務_床單': { date: '2026-12-30', hotel: '巨蛋 房務', item: '床單', count: '9' } });
    for (const [name, file] of [['firestore', 'fake-firestore.js'], ['app', 'fake-app.js'], ['storage', 'fake-storage.js']])
      await page.route(`https://www.gstatic.com/firebasejs/10.13.0/firebase-${name}.js`, r => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(F + '/' + file, 'utf8') }));
    await page.route(/cdn\.(tailwindcss|jsdelivr)/, r => r.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.route('https://script.google.com/**', r => r.fulfill({ status: 500, body: '' }));
    await page.goto('http://localhost:8750/boss_admin.html');
    await page.waitForFunction(() => typeof window.loadInvData === 'function', null, { timeout: 15000 });
    await page.evaluate(() => { document.getElementById('invStartDate').value = '2026-12-29'; document.getElementById('invEndDate').value = '2026-12-31'; document.getElementById('invFetchHotel').value = '測試館'; return loadInvData(); });
    const hotels = await page.evaluate(() => [...document.getElementById('fltInvHotel').options].map(o => o.value).filter(Boolean));
    check(hotels.includes('測試館 房務') && !hotels.includes('巨蛋 房務'), 'unlisted hotel with records is listed for delete: ' + hotels.join('|'));
    check(errors.length === 0, 'no page errors ' + JSON.stringify(errors.slice(0, 2)));
    await page.close();
  }
  await browser.close(); server.close();
})();
