import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryDocId } from './special-inventory.js';
import {
    applyFoldGroupWriteback, applyFoldWriteback, applyShipGroupWriteback, buildWashInventoryWrites, mergeWashInventoryRecord,
} from './wash-inventory.js';
import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING } from './wash-config.js';
import { applyOperatorFold } from './wash-flow.js';

const wash = {
    id: 'wash-1',
    baseName: '驛館',
    department: '房務',
    hotel: '驛館 房務',
    items: [{ item: '羽毛被', qty: 4 }, { item: '枕頭', qty: 8 }],
    status: WASH_STATUS_PENDING,
};

test('write-back uses the wash hotel and fold date, same doc id as 布品登記', () => {
    const writes = buildWashInventoryWrites(wash, {
        date: '2027-01-01', signature: 'fold-sig', timestamp: '2027-01-01T16:00:00+08:00',
    });
    assert.equal(writes[0].id, inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    assert.equal(writes[0].hotel, '驛館 房務');
    assert.equal(writes[0].count, '4');
    assert.deepEqual(writes[0].washSourceIds, ['wash-1']);
    assert.equal(writes[1].item, '枕頭');
});

test('桌裙 write-back uses the same 布品登記 doc id as the other wash items', () => {
    const writes = buildWashInventoryWrites({
        ...wash,
        items: [{ item: '桌裙', qty: 5 }],
    }, {
        date: '2027-01-01', signature: 'fold-sig', timestamp: '2027-01-01T16:00:00+08:00',
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].id, inventoryDocId('2027-01-01', '驛館 房務', '桌裙'));
    assert.equal(writes[0].item, '桌裙');
    assert.equal(writes[0].count, '5');
    assert.deepEqual(writes[0].washSourceIds, ['wash-1']);
});

test('existing 現場數量 is added, not overwritten, and 複點數量 stays', () => {
    const incoming = buildWashInventoryWrites(wash, {
        date: '2027-01-01', signature: 'fold-sig', timestamp: 't2',
    })[0];
    const merged = mergeWashInventoryRecord({
        date: '2027-01-01', hotel: '驛館 房務', item: '羽毛被',
        count: '3', doubleCount: '3', washSourceIds: ['older'],
    }, incoming);
    assert.equal(merged.count, '7');
    assert.equal(merged.doubleCount, '3');
    assert.deepEqual(merged.washSourceIds, ['older', 'wash-1']);
});

test('the same wash id is not added twice', () => {
    const incoming = buildWashInventoryWrites(wash, {
        date: '2027-01-01', signature: 'fold-sig', timestamp: 't2',
    })[0];
    const first = mergeWashInventoryRecord({ count: '3', washSourceIds: [] }, incoming);
    const again = mergeWashInventoryRecord(first, incoming);
    assert.equal(again.count, '7');
    assert.equal(again.alreadyApplied, true);
});

test('fold write-back is a no-op after the card is already 已折疊', () => {
    const first = applyFoldWriteback({
        wash,
        inventoryById: new Map([[inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'), { count: '1' }]]),
        foldOperatorSignature: 'fold-sig',
        foldOperatorSignedAt: '2027-01-01T16:00:00+08:00',
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:01:00+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(first.alreadyDone, false);
    assert.equal(first.washPatch.status, WASH_STATUS_FOLDED);
    assert.equal(first.washPatch.foldOperatorSignature, 'fold-sig');
    assert.equal(first.washPatch.foldShipperSignature, 'ship-sig');
    assert.equal(first.washPatch.foldSignature, 'fold-sig');
    assert.equal(first.inventoryWrites[0].data.count, '5');
    const second = applyFoldWriteback({
        wash: { ...wash, status: WASH_STATUS_FOLDED },
        inventoryById: new Map(),
        foldOperatorSignature: 'fold-sig',
        foldShipperSignature: 'ship-sig',
        foldSignedAt: '2027-01-01T16:00:01+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(second.alreadyDone, true);
    assert.deepEqual(second.inventoryWrites, []);
});

test('an item missing from the department template is still written', () => {
    const writes = buildWashInventoryWrites({
        ...wash,
        items: [{ item: '棉被', qty: 2 }],
    }, { date: '2027-01-01', signature: 'sig', timestamp: 't' });
    assert.equal(writes[0].item, '棉被');
    assert.equal(writes[0].id, '2027-01-01_驛館 房務_棉被');
});

test('a temporary wash item writes back to 布品登記 like the fixed items', () => {
    const writes = buildWashInventoryWrites({
        ...wash,
        items: [{ item: '方巾', qty: 6 }],
    }, { date: '2027-01-01', signature: 'sig', timestamp: 't' });
    assert.equal(writes[0].item, '方巾');
    assert.equal(writes[0].count, '6');
    assert.equal(writes[0].id, inventoryDocId('2027-01-01', '驛館 房務', '方巾'));
});

test('fold still requires a signature', () => {
    assert.throws(() => applyFoldWriteback({
        wash, foldSignedAt: 't', foldDate: '2027-01-01',
    }), /簽名/);
});

test('fold requires both operator and shipper signatures before write-back', () => {
    assert.throws(() => applyFoldWriteback({
        wash,
        foldOperatorSignature: 'op-sig',
        foldOperatorSignedAt: 't',
        foldDate: '2027-01-01',
    }), /出貨人/);
    assert.throws(() => applyFoldWriteback({
        wash,
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: 't',
        foldDate: '2027-01-01',
    }), /作業人/);
    const result = applyFoldWriteback({
        wash,
        foldOperatorSignature: 'op-sig',
        foldOperatorSignedAt: '2027-01-01T16:00:00+08:00',
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:01:00+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(result.alreadyDone, false);
    assert.equal(result.washPatch.foldOperatorSignature, 'op-sig');
    assert.equal(result.washPatch.foldShipperSignature, 'ship-sig');
    assert.equal(result.washPatch.foldOperatorSignedAt, '2027-01-01T16:00:00+08:00');
    assert.equal(result.washPatch.foldShipperSignedAt, '2027-01-01T16:01:00+08:00');
});

test('legacy restore can write back with the old single fold signature', () => {
    const result = applyFoldWriteback({
        wash,
        foldSignature: 'old-sig',
        foldSignedAt: '2027-01-01T16:00:00+08:00',
        foldDate: '2027-01-01',
        requireShipper: false,
    });
    assert.equal(result.washPatch.foldSignature, 'old-sig');
    assert.equal(result.washPatch.foldOperatorSignature, 'old-sig');
    assert.equal(result.washPatch.foldShipperSignature, '');
});

test('group fold writes every wash id once and stays idempotent', () => {
    const washes = [
        { ...wash, id: 'wash-a', items: [{ item: '羽毛被', qty: 4 }] },
        { ...wash, id: 'wash-b', items: [{ item: '羽毛被', qty: 2 }, { item: '枕頭', qty: 3 }] },
    ];
    const payload = {
        foldOperatorSignature: 'op-sig',
        foldOperatorSignedAt: '2027-01-01T16:00:00+08:00',
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:01:00+08:00',
        foldDate: '2027-01-01',
    };
    const first = applyFoldGroupWriteback({
        washes,
        inventoryById: new Map([[inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'), { count: '1', washSourceIds: ['older'] }]]),
        ...payload,
    });
    assert.equal(first.alreadyDone, false);
    assert.deepEqual(first.washPatches.map(row => row.id), ['wash-a', 'wash-b']);
    assert.equal(first.washPatches.every(row => row.washPatch.status === WASH_STATUS_FOLDED), true);
    assert.equal(first.washPatches.every(row => row.washPatch.foldOperatorSignature === 'op-sig' && row.washPatch.foldShipperSignature === 'ship-sig'), true);
    const duvet = first.inventoryWrites.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    const pillow = first.inventoryWrites.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '枕頭'));
    assert.equal(duvet.data.count, '7');
    assert.deepEqual(duvet.data.washSourceIds, ['older', 'wash-a', 'wash-b']);
    assert.equal(pillow.data.count, '3');
    const after = new Map([[inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'), duvet.data], [inventoryDocId('2027-01-01', '驛館 房務', '枕頭'), pillow.data]]);
    const second = applyFoldGroupWriteback({
        washes: washes.map(row => ({ ...row, status: WASH_STATUS_FOLDED })),
        inventoryById: after,
        ...payload,
    });
    assert.equal(second.alreadyDone, true);
    assert.deepEqual(second.inventoryWrites, []);
    const retryPending = applyFoldGroupWriteback({
        washes,
        inventoryById: after,
        ...payload,
    });
    const retryDuvet = retryPending.inventoryWrites.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    assert.equal(retryDuvet.data.count, '7');
    assert.deepEqual(retryDuvet.data.washSourceIds, ['older', 'wash-a', 'wash-b']);
});

test('shipper write-back waits until every item is operator-folded and stays idempotent', () => {
    const started = applyOperatorFold(wash, { items: ['羽毛被'], signature: 'op-sig', signedAt: '2027-01-01T10:00:00+08:00' });
    assert.throws(() => applyShipGroupWriteback({
        washes: [started],
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:00:00+08:00',
        foldDate: '2027-01-01',
    }), /還沒折完|重洗/);
    const ready = applyOperatorFold(started, { items: ['枕頭'], signature: 'op-sig', signedAt: '2027-01-01T10:05:00+08:00' });
    const first = applyShipGroupWriteback({
        washes: [ready],
        inventoryById: new Map(),
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:00:00+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(first.washPatches[0].washPatch.status, WASH_STATUS_FOLDED);
    assert.equal(first.washPatches[0].washPatch.foldShipperSignature, 'ship-sig');
    const duvet = first.inventoryWrites.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    assert.equal(duvet.data.count, '4');
    assert.deepEqual(duvet.data.washSourceIds, ['wash-1']);
    const second = applyShipGroupWriteback({
        washes: [{ ...ready, status: WASH_STATUS_FOLDED }],
        inventoryById: new Map(first.inventoryWrites.map(write => [write.id, write.data])),
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:00:00+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(second.alreadyDone, true);
    const retry = applyShipGroupWriteback({
        washes: [ready],
        inventoryById: new Map(first.inventoryWrites.map(write => [write.id, write.data])),
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: '2027-01-01T16:01:00+08:00',
        foldDate: '2027-01-01',
    });
    assert.equal(retry.inventoryWrites.every(write => write.data.washSourceIds.filter(id => id === 'wash-1').length === 1), true);
    assert.equal(retry.inventoryWrites.find(write => write.id === duvet.id).data.count, '4');
});

test('a voided wash card cannot be folded', () => {
    assert.throws(() => applyFoldWriteback({
        wash: { ...wash, status: '已作廢' },
        foldOperatorSignature: 'sig',
        foldShipperSignature: 'ship',
        foldSignedAt: 't',
        foldDate: '2027-01-01',
    }), /作廢/);
});
