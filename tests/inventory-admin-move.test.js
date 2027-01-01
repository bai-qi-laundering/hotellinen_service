import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    applyDateMove,
    backupDocId,
    createInventoryMockStore,
    describeRecord,
    inventoryDocId,
    planDateMove,
    quantityText,
    restoreDeletedRecord,
    settlementQuantity,
} from '../inventory-admin-move.js';

const now = '2027-01-01 15:04:05';

test('inventory doc id includes the date, hotel department, and item', () => {
    assert.equal(inventoryDocId('2026-12-29', '媚力泊 房務', '床單'), '2026-12-29_媚力泊 房務_床單');
    assert.equal(inventoryDocId('2026-12-29', '媚力泊 房務', '大/中'), '2026-12-29_媚力泊 房務_大-中');
});

test('signed records keep a visible quantity, including zero', () => {
    assert.equal(quantityText(0), '0');
    assert.equal(quantityText('0'), '0');
    assert.equal(quantityText(''), '未填');
    assert.equal(settlementQuantity({ count: '4', doubleCount: '' }), '4');
    assert.equal(settlementQuantity({ count: '4', doubleCount: '6' }), '6');
    const shown = describeRecord({
        date: '2026-12-29', hotel: '媚力泊 房務', item: '床單',
        count: '18', doubleCount: '18', signature: 'sig',
    });
    assert.equal(shown.count, '18');
    assert.equal(shown.doubleCount, '18');
    assert.equal(shown.signed, true);
    assert.equal(shown.department, '房務');
});

test('a signed record can move and keeps signature, counts, and wash sources', () => {
    const source = {
        date: '2026-12-29', hotel: '媚力泊 房務', item: '被套',
        count: '12', doubleCount: '11', signature: 'aunt', doubleSignature: 'sup',
        washSourceIds: ['wash-1'], department: '房務', note: '現場已簽',
    };
    const plan = planDateMove({
        sourceId: '2026-12-29_媚力泊 房務_被套',
        source,
        newDate: '2026-12-30',
        now,
    });
    assert.equal(plan.newId, '2026-12-30_媚力泊 房務_被套');
    assert.equal(plan.moved.signature, 'aunt');
    assert.equal(plan.moved.doubleSignature, 'sup');
    assert.equal(plan.moved.count, '12');
    assert.equal(plan.moved.doubleCount, '11');
    assert.deepEqual(plan.moved.washSourceIds, ['wash-1']);
    assert.equal(plan.moved.department, '房務');
    assert.equal(plan.moved.date, '2026-12-30');
    assert.match(plan.moved.lastDateMove, /從 2026-12-29 改到 2026-12-30/);
    assert.equal(plan.backup, null);
});

test('target date conflict lists both quantities and does not merge', () => {
    const source = { date: '2026-12-29', hotel: '媚力泊 房務', item: '床單', count: '18', doubleCount: '18', signature: 'sig' };
    const target = { date: '2026-12-30', hotel: '媚力泊 房務', item: '床單', count: '3', doubleCount: '3', note: '寫錯' };
    assert.throws(() => planDateMove({
        sourceId: '2026-12-29_媚力泊 房務_床單',
        source,
        targetId: '2026-12-30_媚力泊 房務_床單',
        target,
        newDate: '2026-12-30',
        now,
    }), error => {
        assert.equal(error.code, 'TARGET_CONFLICT');
        assert.equal(error.summary.source.count, '18');
        assert.equal(error.summary.target.count, '3');
        assert.equal(error.summary.source.signed, true);
        return true;
    });
});

test('overwrite backs up the wrong target and keeps the moved signature', () => {
    const store = createInventoryMockStore();
    const sourceId = '2026-12-29_媚力泊 房務_床單';
    const targetId = '2026-12-30_媚力泊 房務_床單';
    const plan = planDateMove({
        sourceId,
        source: store.records[sourceId],
        targetId,
        target: store.records[targetId],
        newDate: '2026-12-30',
        overwrite: true,
        now,
    });
    const backupId = backupDocId(targetId, now);
    applyDateMove(store, plan, backupId);
    assert.equal(store.records[sourceId], undefined);
    assert.equal(store.records[targetId].count, '18');
    assert.equal(store.records[targetId].signature, store.records[targetId].doubleSignature);
    assert.ok(store.records[targetId].signature);
    assert.equal(store.deletes[backupId].record.count, '3');
    assert.equal(store.deletes[backupId].record.note, '這筆日期寫錯');
    delete store.records[targetId];
    restoreDeletedRecord(store, backupId);
    assert.equal(store.records[targetId].count, '3');
});

test('boss admin shows quantities and asks before overwrite', () => {
    const admin = fs.readFileSync(new URL('../boss_admin.html', import.meta.url), 'utf8');
    assert.match(admin, /inventory-admin-move\.js/);
    assert.match(admin, /quantityText\(r\.count\)/);
    assert.match(admin, /quantityText\(r\.doubleCount\)/);
    assert.match(admin, /覆蓋/);
    assert.match(admin, /inventory_record_deletes/);
    assert.match(admin, /invMock/);
    assert.equal(admin.includes('r.count || \'-\''), false);
    assert.match(admin, /物流簽收/);
});
