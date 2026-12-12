// 共用 Firebase 防護：沒網路要明確提示；連線元件壞掉要能重新連線。node tests/firebase-guard-browser.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const ROOT = path.join(__dirname, '..');
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (e, b) => { if (e) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': p.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(b); });
}).listen(8735);
const check = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const ASSERT = 'FIRESTORE (10.13.0) INTERNAL ASSERTION FAILED: Unexpected state';
(async () => {
  const browser = await chromium.launch(), context = await browser.newContext(), page = await context.newPage();
  await page.route(/^https:\/\//, r => r.fulfill({ status: 503, body: '' }));
  const pageHtml = '<!doctype html><html><head><meta charset="utf-8"><script src="/firebase-guard.js"></script></head><body><p>page</p></body></html>';
  await page.route('http://localhost:8735/guard-test.html', r => r.fulfill({ contentType: 'text/html', body: pageHtml }));
  await page.goto('http://localhost:8735/guard-test.html');
  const text = id => page.evaluate(i => document.getElementById(i)?.innerText || '', id);
  check(await text('firebase-guard-offline') === '', 'no offline banner while online');
  await context.setOffline(true);
  await page.waitForTimeout(100);
  check((await text('firebase-guard-offline')).includes('連不上 Firebase'), 'offline shows that Firebase cannot be reached');
  await context.setOffline(false);
  await page.waitForTimeout(100);
  check(await text('firebase-guard-offline') === '', 'banner disappears when the network returns');
  await page.evaluate(m => { try { throw new Error(m); } catch (e) { console.error('讀取失敗', e); } }, ASSERT);
  const broken = await text('firebase-guard-broken');
  check(broken.includes('Firebase 連線元件異常') && broken.includes('秒後自動重新連線'), 'a caught broken-client error still shows the reconnect banner: ' + broken);
  await page.click('#firebase-guard-broken button:nth-of-type(2)');
  await page.waitForTimeout(1200);
  check((await text('firebase-guard-broken')).includes('請按「重新連線」'), '稍後 cancels the automatic reload');
  let reloaded = false; page.once('load', () => { reloaded = true; });
  await page.click('#firebase-guard-broken button');
  await page.waitForTimeout(500);
  check(reloaded, '重新連線 reloads the page');
  // A self-healing page (finance) is not interrupted.
  await page.evaluate(m => { window.FirebaseGuardSelfHeal = true; console.error(new Error(m)); }, ASSERT);
  check(await text('firebase-guard-broken') === '', 'self-healing page is not interrupted');
  // Unhandled rejection is also caught.
  await page.reload();
  await page.evaluate(m => { Promise.reject(new Error(m)); }, ASSERT);
  await page.waitForTimeout(200);
  check((await text('firebase-guard-broken')).includes('Firebase 連線元件異常'), 'unhandled rejection shows the reconnect banner');
  await browser.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
