import test from 'node:test';
import assert from 'node:assert/strict';
import { WASH_STATUS_PARTIAL, WASH_STATUS_PENDING } from './wash-config.js';
import {
    latestWashSlip, planWashSave, prefillWashQty, washSlipId,
} from './wash-slip.js';

const base = {
    baseName: '驛館',
    department: '房務',
    hotel: '驛館 房務',
    washDate: '2027-01-02',
};

test('slip id is stable for one Taipei day, hotel, and department', () => {
    assert.equal(washSlipId('2027-01-02', '驛館', '房務'), 'wash_2027-01-02_驛館_房務');
});

test('latest slip is the one wash registration edits, older slips stay separate', () => {
    const found = latestWashSlip([
        { id: 'old', ...base, washSignedAt: '2027-01-02T08:00:00+08:00', status: WASH_STATUS_PENDING, items: [{ item: '枕頭', qty: 1 }] },
        { id: 'new', ...base, washSignedAt: '2027-01-02T11:00:00+08:00', status: WASH_STATUS_PENDING, items: [{ item: '枕頭', qty: 4 }] },
        { id: 'other', ...base, department: '特處', washSignedAt: '2027-01-02T12:00:00+08:00', status: WASH_STATUS_PENDING, items: [{ item: '窗簾', qty: 1 }] },
    ], '2027-01-02', '驛館', '房務');
    assert.equal(found.latest.id, 'new');
    assert.equal(found.olderCount, 1);
});

test('overwrite before any fold replaces quantities and writes before/after audit', () => {
    const existing = {
        id: 'wash-1', ...base, status: WASH_STATUS_PENDING,
        washSignature: 'old', washSignedAt: '2027-01-02T09:00:00+08:00',
        items: [{ item: '羽毛被', qty: 2 }, { item: '方巾', qty: 6 }],
        audit: [],
    };
    const plan = planWashSave({
        existing,
        ...base,
        items: [{ item: '羽毛被', qty: 5 }],
        washSignature: 'new',
        washSignedAt: '2027-01-02T10:00:00+08:00',
    });
    assert.equal(plan.created, false);
    assert.equal(plan.id, 'wash-1');
    assert.deepEqual(plan.record.items, [{ item: '羽毛被', qty: 5 }]);
    assert.equal(plan.record.washSignature, 'new');
    assert.equal(plan.record.status, WASH_STATUS_PENDING);
    assert.equal(plan.record.audit.length, 1);
    assert.equal(plan.record.audit[0].action, '重新登記');
    assert.equal(plan.record.audit[0].before.items[0].qty, 2);
    assert.equal(plan.record.audit[0].after.items[0].qty, 5);
});

test('unchanged folded qty keeps the operator tick, changed and new items unfold, removed items drop', () => {
    const existing = {
        id: 'wash-2', ...base, status: WASH_STATUS_PARTIAL,
        washSignature: 'old', washSignedAt: '2027-01-02T09:00:00+08:00',
        foldOperatorSignature: 'op', foldOperatorSignedAt: '2027-01-02T09:30:00+08:00',
        items: [
            { item: '毛毯', qty: 2, foldedQty: 2, operatorSignature: 'op', operatorSignedAt: '2027-01-02T09:30:00+08:00' },
            { item: '床裙', qty: 3, foldedQty: 2, rewashQty: 1, reworkCount: 1, rewashReason: '髒污', operatorSignature: 'op', reworkHistory: [{ qty: 1, reason: '髒污' }] },
            { item: '枕頭', qty: 4, foldedQty: 4, operatorSignature: 'op' },
        ],
    };
    const plan = planWashSave({
        existing,
        ...base,
        items: [{ item: '毛毯', qty: 2 }, { item: '床裙', qty: 5 }, { item: '桌裙', qty: 1 }],
        washSignature: 'new',
        washSignedAt: '2027-01-02T10:00:00+08:00',
    });
    const byItem = Object.fromEntries(plan.record.items.map(line => [line.item, line]));
    assert.equal(byItem['毛毯'].foldedQty, 2);
    assert.equal(byItem['毛毯'].operatorSignature, 'op');
    assert.equal(byItem['床裙'].qty, 5);
    assert.equal(byItem['床裙'].foldedQty || 0, 0);
    assert.equal(byItem['床裙'].rewashQty || 0, 0);
    assert.equal(byItem['床裙'].reworkHistory.length, 1);
    assert.equal(byItem['桌裙'].foldedQty || 0, 0);
    assert.equal(byItem['枕頭'], undefined);
    assert.equal(plan.record.status, WASH_STATUS_PARTIAL);
});

test('shipped slips cannot be overwritten from wash registration', () => {
    assert.throws(() => planWashSave({
        existing: {
            id: 'wash-3', ...base, status: '已折疊',
            foldShipperSignature: 'ship', washSignature: 'old',
            items: [{ item: '窗簾', qty: 1 }],
        },
        ...base,
        items: [{ item: '窗簾', qty: 2 }],
        washSignature: 'new',
        washSignedAt: '2027-01-02T10:00:00+08:00',
    }), /洗滌登記後台/);
});

test('reopening prefills fixed and temporary quantities', () => {
    const filled = prefillWashQty({
        items: [{ item: '羽毛被', qty: 2 }, { item: '方巾', qty: 6 }],
    });
    assert.equal(filled.qtyByItem['羽毛被'], '2');
    assert.equal(filled.qtyByItem['方巾'], '6');
    assert.deepEqual(filled.extraItems, ['方巾']);
});
