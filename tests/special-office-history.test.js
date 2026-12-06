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

test('office items can open the same return-wash block; shipped cards and other departments do not', () => {
    const page = fs.readFileSync(new URL('../special.html', import.meta.url), 'utf8');
    const renderSheets = page.slice(page.indexOf('function renderSheets()'), page.indexOf('function render()'));
    const returnWash = renderSheets.slice(renderSheets.indexOf('const returnWash'), renderSheets.indexOf('return `<div class="py-3 border-b'));
    assert.match(returnWash, /sheet\.sent \? '' :/);
    assert.match(returnWash, /data-action="open-office-return"/);
    assert.match(returnWash, /data-testid="office-return"/);
    assert.match(returnWash, />退回洗滌</);
    assert.equal(renderSheets.includes('<img'), false);
    assert.equal(renderSheets.includes('無簽名'), false);

    const historyCard = renderSheets.slice(renderSheets.indexOf('const renderHistoryCard'), renderSheets.indexOf('const historyGroups'));
    assert.equal(historyCard.includes('open-office-return'), false);
    assert.equal(historyCard.includes('退回洗滌'), false);
    assert.match(renderSheets, /toggle-office-history/);
    assert.match(renderSheets, /groupOfficeHistory/);

    const wash = page.slice(page.indexOf('function renderWash()'), page.indexOf('function renderCards()'));
    const cards = page.slice(page.indexOf('function renderCards()'), page.indexOf('function hotelNames('));
    assert.equal(wash.includes('open-office-return'), false);
    assert.equal(cards.includes('open-office-return'), false);

    const actions = page.slice(page.indexOf('function paintActions('), page.indexOf('function openItem('));
    assert.match(actions, /doc\.status === '待摺疊' \|\| doc\.status === '重工中' \|\| doc\.status === '已簽名'/);
    assert.match(actions, /returnWashBlock\(doc, '退回洗滌'\)/);
    assert.equal(actions.includes('confirm-rework'), false);
    assert.equal(actions.includes('退回洗滌重工'), false);
    assert.equal(actions.includes('open-office-return'), false);

    const spread = page.slice(page.indexOf('function paintSpread('), page.indexOf('function paintWash('));
    assert.match(spread, /\$\{returnWashBlock\(doc\)\}/);
    assert.equal(spread.includes('confirm-rework'), false);

    const officeReturn = page.slice(page.indexOf('function paintOfficeReturn('), page.indexOf('function showItemSaved('));
    assert.match(officeReturn, /returnWashBlock\(doc, '退回洗滌'\)/);
    assert.match(officeReturn, /id="foldCanvas"/);
    assert.match(officeReturn, /doc\.status !== '已簽名'/);
    assert.equal(officeReturn.includes('<img'), false);

    const confirm = page.slice(page.indexOf('async function confirmReturn()'), page.indexOf('function toggleOfficeCheck('));
    assert.match(confirm, /if \(!foldPad\?\.hasInk\(\)\) return toast\('請先簽名'\)/);
    assert.match(confirm, /returnToWash\(/);
    assert.match(confirm, /reason: chosenReason\(\)/);
    assert.equal(page.includes('data-action="confirm-rework"'), false);
    assert.equal(page.includes('退回洗滌重工，暫不出貨'), false);
    assert.match(page, /label = '簽名並退回洗滌'/);
});
