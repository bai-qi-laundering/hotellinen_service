import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { partitionOfficeSheets, groupOfficeHistory } from '../special-office-view.js';

test('office history is separate from sheets still waiting to send', () => {
    const entries = [
        { index: 0, sheet: { sent: false, hotel: '鉑麗' } },
        { index: 1, sheet: { sent: true, shipDate: '2026-12-01', hotel: '捷站前' } },
        { index: 2, sheet: { sent: false, hotel: '巨蛋' } },
    ];
    const { open, history } = partitionOfficeSheets(entries);
    assert.deepEqual(open.map(entry => entry.sheet.hotel), ['鉑麗', '巨蛋']);
    assert.deepEqual(history.map(entry => entry.sheet.hotel), ['捷站前']);
});

test('office history groups by ship date, newest first, blank dates last', () => {
    const history = [
        { index: 4, sheet: { sent: true, shipDate: '2026-11-01', hotel: '甲' } },
        { index: 2, sheet: { sent: true, shipDate: '2026-12-01', hotel: '丙' } },
        { index: 1, sheet: { sent: true, shipDate: '2026-12-01', hotel: '乙' } },
        { index: 3, sheet: { sent: true, shipDate: '', hotel: '丁' } },
        { index: 5, sheet: { sent: true, shipDate: '2026-11-20', hotel: '戊' } },
    ];
    const groups = groupOfficeHistory(history);
    assert.deepEqual(groups.map(group => group.shipDate), ['2026-12-01', '2026-11-20', '2026-11-01', '']);
    assert.deepEqual(groups[0].entries.map(entry => entry.sheet.hotel), ['乙', '丙']);
    assert.equal(groups.at(-1).entries[0].sheet.hotel, '丁');
});

test('office sheet list hides stored signatures; other views still show them', () => {
    const page = fs.readFileSync(new URL('../special.html', import.meta.url), 'utf8');
    const renderSheets = page.slice(page.indexOf('function renderSheets()'), page.indexOf('function render()'));
    assert.equal(renderSheets.includes('<img'), false);
    assert.equal(renderSheets.includes('無簽名'), false);
    assert.match(renderSheets, /toggle-office-history/);
    assert.match(renderSheets, /groupOfficeHistory/);
    assert.match(renderSheets, /data-office-history-card/);
    assert.match(renderSheets, /data-office-history-hotel/);
    assert.match(renderSheets, /一個出貨日一張卡片，最新的在最前面/);
    const historyList = renderSheets.slice(renderSheets.indexOf('const historyList'), renderSheets.indexOf('const searching'));
    assert.match(historyList, /renderHistoryCard/);
    assert.equal(historyList.includes('renderSheet'), false);

    const wash = page.slice(page.indexOf('function renderWash()'), page.indexOf('function renderCards()'));
    const cards = page.slice(page.indexOf('function renderCards()'), page.indexOf('function hotelNames('));
    assert.equal(wash.includes('toggle-office-history'), false);
    assert.equal(cards.includes('toggle-office-history'), false);
    assert.equal(cards.includes('groupOfficeHistory'), false);

    const actions = page.slice(page.indexOf('function paintActions('), page.indexOf('function openItem('));
    assert.match(actions, /alt="摺疊簽名"/);
    assert.match(page, /id="officeCanvas"/);
    assert.match(page, /storeSignature\(officePad\.dataUrl\(\)/);

    const admin = fs.readFileSync(new URL('../boss_admin.html', import.meta.url), 'utf8');
    assert.match(admin, /alt="摺疊簽名"/);
    assert.match(admin, /alt="辦公室簽名"/);
});
