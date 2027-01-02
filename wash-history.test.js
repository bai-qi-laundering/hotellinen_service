import test from 'node:test';
import assert from 'node:assert/strict';
import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING, WASH_STATUS_VOIDED } from './wash-config.js';
import {
    defaultWashHistoryRange, filterWashHistory, washHistoryItemsText, washHistoryStatus,
} from './wash-history.js';

const rows = [
    { id: 'old', baseName: '天慕', department: '餐廳', washDate: '2026-12-20', washSignedAt: '2026-12-20T09:00:00+08:00', status: WASH_STATUS_FOLDED, items: [{ item: '口布', qty: 3 }] },
    { id: 'mid', baseName: 'H2O', department: '西餐', washDate: '2026-12-30', washSignedAt: '2026-12-30T10:00:00+08:00', status: WASH_STATUS_PENDING, items: [{ item: '口布', qty: 4 }, { item: '方巾', qty: 2 }] },
    { id: 'new', baseName: '天慕', department: '餐廳', washDate: '2027-01-02', washSignedAt: '2027-01-02T08:00:00+08:00', status: WASH_STATUS_PENDING, items: [{ item: '口布', qty: 7 }] },
    { id: 'void', baseName: '天慕', department: '餐廳', washDate: '2027-01-01', washSignedAt: '2027-01-01T08:00:00+08:00', status: WASH_STATUS_VOIDED, deleted: true, items: [{ item: '口布', qty: 1 }] },
];

test('history default range covers the latest 14 Taipei days', () => {
    assert.deepEqual(defaultWashHistoryRange('2027-01-02'), { start: '2026-12-20', end: '2027-01-02' });
});

test('history filters by date, hotel, and department, newest first, and keeps voided slips', () => {
    const listed = filterWashHistory(rows, { start: '2026-12-20', end: '2027-01-02', hotel: '天慕', department: '餐廳' });
    assert.deepEqual(listed.map(row => row.id), ['new', 'void', 'old']);
    assert.equal(washHistoryStatus(listed[1]), WASH_STATUS_VOIDED);
    assert.equal(washHistoryItemsText(rows[1]), '口布×4、方巾×2');
});

test('wash history page has no edit controls', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync(new URL('./wash.html', import.meta.url), 'utf8');
    assert.equal(html.includes('id="historyView"'), true);
    assert.equal(html.includes('登記日期'), true);
    assert.equal(html.includes('type="date"'), false);
    assert.match(html, /歷史紀錄/);
    const history = html.slice(html.indexOf('id="historyView"'), html.indexOf('id="historySigModal"'));
    assert.match(history, /只能查看/);
    assert.equal(/onclick="[^"]*(edit|delete|openWashSign|confirmWash)/i.test(history), false);
    assert.equal(history.includes('簽名送出'), false);
});

test('wash page header keeps only the history button', async () => {
    const fs = await import('node:fs');
    const html = fs.readFileSync(new URL('./wash.html', import.meta.url), 'utf8');
    const header = html.slice(html.indexOf('id="homeView"'), html.indexOf('id="hotelGrid"'));
    assert.match(header, /歷史紀錄/);
    assert.equal(header.includes('href="wash-fold.html"'), false);
    assert.equal(header.includes('href="index.html"'), false);
    assert.equal(html.includes('href="wash-fold.html"'), false);
    assert.equal(html.includes('href="index.html"'), false);
});
