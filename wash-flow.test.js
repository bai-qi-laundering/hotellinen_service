import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingFoldCards, foldedHistoryCards, buildWashRecord, foldOperatorSignatureOf, foldShipperSignatureOf, isLegacyFoldSignature } from './wash-flow.js';
import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING } from './wash-config.js';

const rows = [
    { id: 'new', status: WASH_STATUS_PENDING, baseName: '好六', department: '房務', washSignedAt: '2027-01-01T08:05:00+08:00', items: [{ item: '涼被', qty: 6 }] },
    { id: 'old', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', washSignedAt: '2026-12-30T09:10:00+08:00', items: [{ item: '羽毛被', qty: 4 }] },
    { id: 'mid', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', washSignedAt: '2026-12-31T14:20:00+08:00', items: [{ item: '毛毯', qty: 2 }] },
    { id: 'done', status: WASH_STATUS_FOLDED, baseName: '文七', department: '房務', washSignedAt: '2026-12-29T11:00:00+08:00', foldSignedAt: '2026-12-29T16:40:00+08:00', items: [{ item: '窗簾', qty: 1 }] },
    { id: 'voided', status: '已作廢', deleted: true, baseName: '好六', department: '房務', washSignedAt: '2027-01-01T09:00:00+08:00', items: [{ item: '涼被', qty: 1 }] },
];

test('pending fold cards are oldest wash time first', () => {
    assert.deepEqual(pendingFoldCards(rows).map(row => row.id), ['old', 'mid', 'new']);
});

test('folded cards stay off the pending list and history is newest first', () => {
    assert.equal(pendingFoldCards(rows).some(row => row.id === 'done'), false);
    assert.deepEqual(foldedHistoryCards(rows).map(row => row.id), ['done']);
});

test('search matches hotel, department, or item', () => {
    assert.deepEqual(pendingFoldCards(rows, '羽毛被').map(row => row.id), ['old']);
    assert.deepEqual(pendingFoldCards(rows, '日航').map(row => row.id), ['mid']);
});

test('voided cards stay off pending and history lists', () => {
    assert.equal(pendingFoldCards(rows).some(row => row.id === 'voided'), false);
    assert.equal(foldedHistoryCards(rows).some(row => row.id === 'voided'), false);
});

test('a wash record starts as 待折疊', () => {
    const record = buildWashRecord({
        id: 'a', baseName: '驛館', department: '房務', hotel: '驛館 房務',
        items: [{ item: '枕頭', qty: 2 }], washSignature: 'sig', washSignedAt: 't', washDate: '2027-01-01',
    });
    assert.equal(record.status, WASH_STATUS_PENDING);
    assert.equal(record.hotel, '驛館 房務');
    assert.equal(record.foldOperatorSignature, '');
    assert.equal(record.foldShipperSignature, '');
});

test('legacy fold signature is treated as 作業人 and new records keep both signatures', () => {
    const legacy = { foldSignature: 'old-sig' };
    const both = { foldOperatorSignature: 'op-sig', foldShipperSignature: 'ship-sig', foldSignature: 'op-sig' };
    assert.equal(foldOperatorSignatureOf(legacy), 'old-sig');
    assert.equal(foldShipperSignatureOf(legacy), '');
    assert.equal(isLegacyFoldSignature(legacy), true);
    assert.equal(foldOperatorSignatureOf(both), 'op-sig');
    assert.equal(foldShipperSignatureOf(both), 'ship-sig');
    assert.equal(isLegacyFoldSignature(both), false);
});
