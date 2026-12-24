import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeOutstanding, stageText } from './special-outstanding.js';

test('未回＝還沒由辦公室送出；重工拆出的件數一起算，已刪除的不算', () => {
    const summary = summarizeOutstanding([
        { receivedDate: '2026-12-14', item: '特處床單', qty: 2, status: '待洗滌' },
        { receivedDate: '2026-12-14', item: '床單', qty: 1, status: '重工中', splitOf: 'a' },
        { receivedDate: '2026-12-14', item: '特處床單', qty: 3, status: '已送出' },
        { receivedDate: '2026-12-14', item: '特處被套', qty: 1, status: '已簽名' },
        { receivedDate: '2026-12-15', item: '特處被套', qty: 4, status: '待摺疊' },
        { receivedDate: '2026-12-15', item: '特處被套', qty: 9, status: '待洗滌', deleted: true },
    ]);
    assert.equal(summary.total, 8);
    const day = summary.byDate.get('2026-12-14');
    assert.equal(day.get('特處床單').qty, 3);
    assert.equal(stageText(day.get('特處床單').stages), '洗滌 2、重工 1');
    assert.equal(stageText(day.get('特處被套').stages), '辦公室 1');
    assert.equal(summary.byDate.get('2026-12-15').get('特處被套').qty, 4);
    assert.deepEqual(summary.items, ['特處床單', '特處被套']);
});

test('全部送回時未回是 0', () => {
    assert.equal(summarizeOutstanding([{ receivedDate: '2026-12-14', item: '特處床單', qty: 2, status: '已送出' }]).total, 0);
});

test('對點單和特處件數不一樣的品項會被列出（已送出的也算在特處件數裡）', async () => {
    const { sheetMismatches } = await import('./special-outstanding.js');
    const summary = summarizeOutstanding([
        { receivedDate: '2026-12-22', item: '特處床單', qty: 1, status: '待撐開' },
        { receivedDate: '2026-12-22', item: '特處被套', qty: 2, status: '已送出' },
    ]);
    const rows = sheetMismatches([{ item: '特處床單', quantity: '3' }, { item: '特處被套', quantity: '2' }], summary.tracked.get('2026-12-22'));
    assert.deepEqual(rows, [{ item: '特處床單', sheet: 3, tracked: 1 }]);
});
