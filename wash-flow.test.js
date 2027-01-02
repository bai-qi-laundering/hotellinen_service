import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingFoldCards, foldedHistoryCards, pendingFoldGroups, buildWashRecord, foldOperatorSignatureOf, foldShipperSignatureOf, isLegacyFoldSignature, isWashOverdue, applyOperatorFold, returnWashItem, completeWashRewash, foldBoardColumns, groupShipProgress } from './wash-flow.js';
import { WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING } from './wash-config.js';

const rows = [
    { id: 'new', status: WASH_STATUS_PENDING, baseName: '好六', department: '房務', washSignedAt: '2027-01-01T08:05:00+08:00', items: [{ item: '涼被', qty: 6 }] },
    { id: 'old', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', washSignedAt: '2026-12-30T09:10:00+08:00', items: [{ item: '羽毛被', qty: 4 }] },
    { id: 'mid', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', washSignedAt: '2026-12-31T14:20:00+08:00', items: [{ item: '毛毯', qty: 2 }] },
    { id: 'done', status: WASH_STATUS_FOLDED, baseName: '文七', department: '房務', washSignedAt: '2026-12-29T11:00:00+08:00', foldSignedAt: '2026-12-29T16:40:00+08:00', items: [{ item: '窗簾', qty: 1 }] },
    { id: 'voided', status: '已作廢', deleted: true, baseName: '好六', department: '房務', washSignedAt: '2027-01-01T09:00:00+08:00', items: [{ item: '涼被', qty: 1 }] },
];

test('pending fold cards are oldest wash date first, then earliest wash time', () => {
    assert.deepEqual(pendingFoldCards(rows).map(row => row.id), ['old', 'mid', 'new']);
    const mixed = [
        { id: 'later-same-day', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', washDate: '2026-12-31', washSignedAt: '2026-12-31T16:00:00+08:00', items: [{ item: '毛毯', qty: 1 }] },
        { id: 'older-date', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T18:00:00+08:00', items: [{ item: '枕頭', qty: 1 }] },
        { id: 'earlier-same-day', status: WASH_STATUS_PENDING, baseName: '好六', department: '房務', washDate: '2026-12-31', washSignedAt: '2026-12-31T08:00:00+08:00', items: [{ item: '涼被', qty: 1 }] },
    ];
    assert.deepEqual(pendingFoldCards(mixed).map(row => row.id), ['older-date', 'earlier-same-day', 'later-same-day']);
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

test('same wash date, hotel, and department share one fold card with summed items', () => {
    const grouped = pendingFoldGroups([
        { id: 'a', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', hotel: '驛館 房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T09:10:00+08:00', items: [{ item: '羽毛被', qty: 4 }, { item: '枕頭', qty: 8 }] },
        { id: 'b', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', hotel: '驛館 房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T11:40:00+08:00', items: [{ item: '羽毛被', qty: 2 }, { item: '枕頭', qty: 3 }] },
        { id: 'c', status: WASH_STATUS_PENDING, baseName: '驛館', department: '特處', hotel: '驛館 特處', washDate: '2026-12-29', washSignedAt: '2026-12-29T12:00:00+08:00', items: [{ item: '窗簾', qty: 1 }] },
        { id: 'd', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', hotel: '日航 房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T13:00:00+08:00', items: [{ item: '毛毯', qty: 2 }] },
        { id: 'e', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', hotel: '驛館 房務', washDate: '2026-12-30', washSignedAt: '2026-12-30T09:00:00+08:00', items: [{ item: '羽毛被', qty: 1 }] },
    ], '', '2027-01-01');
    assert.deepEqual(grouped.map(card => card.key), [
        '2026-12-29|驛館|房務',
        '2026-12-29|驛館|特處',
        '2026-12-29|日航|房務',
        '2026-12-30|驛館|房務',
    ]);
    assert.equal(grouped[0].slipCount, 2);
    assert.deepEqual(grouped[0].ids, ['a', 'b']);
    assert.deepEqual(grouped[0].items, [{ item: '羽毛被', qty: 6 }, { item: '枕頭', qty: 11 }]);
    assert.equal(grouped[1].department, '特處');
    assert.equal(grouped[2].slipCount, 1);
    assert.deepEqual(grouped.map(card => card.washDate), ['2026-12-29', '2026-12-29', '2026-12-29', '2026-12-30']);
});

test('wash cards turn red only when today minus wash date is more than 2 days', () => {
    assert.equal(isWashOverdue({ washDate: '2026-12-29' }, '2027-01-01'), true);
    assert.equal(isWashOverdue({ washDate: '2026-12-30' }, '2027-01-01'), false);
    assert.equal(isWashOverdue({ washDate: '2026-12-31' }, '2027-01-01'), false);
    assert.equal(isWashOverdue({ washDate: '2027-01-01' }, '2027-01-01'), false);
    const cards = pendingFoldGroups([
        { id: 'red', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T09:00:00+08:00', items: [{ item: '枕頭', qty: 1 }] },
        { id: 'ok', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', washDate: '2026-12-30', washSignedAt: '2026-12-30T09:00:00+08:00', items: [{ item: '枕頭', qty: 1 }] },
    ], '', '2027-01-01');
    assert.equal(cards.find(card => card.ids.includes('red')).overdue, true);
    assert.equal(cards.find(card => card.ids.includes('ok')).overdue, false);
});

test('operator tick, rewash split, and rewash return keep the original qty', () => {
    const start = {
        id: 'wash-split', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', hotel: '驛館 房務',
        washDate: '2026-12-31', washSignedAt: '2026-12-31T09:00:00+08:00',
        items: [{ item: '床單', qty: 2 }, { item: '枕頭', qty: 1 }],
    };
    const folded = applyOperatorFold(start, { items: ['床單'], signature: 'op-sig', signedAt: '2027-01-01T10:00:00+08:00' });
    assert.equal(folded.status, WASH_STATUS_PARTIAL);
    assert.equal(folded.items[0].foldedQty, 2);
    assert.equal(folded.items[0].operatorSignature, 'op-sig');
    assert.equal(folded.items[0].operatorSignedAt, '2027-01-01T10:00:00+08:00');
    assert.equal(folded.items[1].foldedQty || 0, 0);
    const openColumns = foldBoardColumns([folded], '', '2027-01-01');
    assert.deepEqual(openColumns[0].sections[0].rows.map(row => [row.item, row.kind, row.qty]), [['床單', 'folded', 2], ['枕頭', 'open', 1]]);
    const split = returnWashItem(folded, { item: '床單', qty: 1, reason: '髒污', at: '2027-01-01T11:00:00+08:00' });
    assert.equal(split.items[0].qty, 2);
    assert.equal(split.items[0].foldedQty, 1);
    assert.equal(split.items[0].rewashQty, 1);
    assert.equal(split.items[0].reworkCount, 1);
    assert.match(split.items[0].reworkHistory[0].reason, /髒污/);
    const columns = foldBoardColumns([split], '', '2027-01-01');
    const rows = columns[0].sections[0].rows.filter(row => row.item === '床單');
    assert.deepEqual(rows.map(row => [row.kind, row.qty]), [['folded', 1], ['rewash', 1]]);
    assert.equal(columns[0].sections[0].progress.ready, false);
    assert.match(columns[0].sections[0].progress.label, /重洗 1/);
    const back = completeWashRewash(split, { item: '床單', at: '2027-01-01T15:00:00+08:00' });
    assert.equal(back.items[0].rewashQty, 0);
    assert.equal(back.items[0].foldedQty, 1);
    assert.equal(back.items[0].qty, 2);
    const again = returnWashItem(back, { item: '床單', qty: 1, reason: '破損', at: '2027-01-01T16:00:00+08:00' });
    assert.equal(again.items[0].reworkCount, 2);
    const ready = applyOperatorFold(
        applyOperatorFold(completeWashRewash(again, { item: '床單', at: '2027-01-01T17:00:00+08:00' }), { items: ['床單'], signature: 'op-sig', signedAt: '2027-01-01T17:10:00+08:00' }),
        { items: ['枕頭'], signature: 'op-sig', signedAt: '2027-01-01T17:11:00+08:00' },
    );
    assert.equal(groupShipProgress([ready]).ready, true);
    assert.equal(ready.status, WASH_STATUS_PARTIAL);
});

test('fold columns stay oldest first and a date older than 2 days is red', () => {
    const columns = foldBoardColumns([
        { id: 'new', status: WASH_STATUS_PENDING, baseName: '好六', department: '房務', washDate: '2027-01-01', washSignedAt: '2027-01-01T08:00:00+08:00', items: [{ item: '涼被', qty: 1 }] },
        { id: 'old', status: WASH_STATUS_PENDING, baseName: '驛館', department: '房務', washDate: '2026-12-29', washSignedAt: '2026-12-29T08:00:00+08:00', items: [{ item: '枕頭', qty: 1 }] },
        { id: 'mid', status: WASH_STATUS_PENDING, baseName: '日航', department: '房務', washDate: '2026-12-30', washSignedAt: '2026-12-30T08:00:00+08:00', items: [{ item: '毛毯', qty: 1 }] },
    ], '', '2027-01-01');
    assert.deepEqual(columns.map(column => column.washDate), ['2026-12-29', '2026-12-30', '2027-01-01']);
    assert.equal(columns[0].overdue, true);
    assert.equal(columns[1].overdue, false);
});

test('a temporary item can be ticked, signed, and returned to wash', () => {
    const start = buildWashRecord({
        id: 'wash-temp', baseName: '驛館', department: '房務', hotel: '驛館 房務',
        items: [{ item: '方巾', qty: 4 }],
        washSignature: 'wash-sig', washSignedAt: '2027-01-01T09:00:00+08:00', washDate: '2027-01-01',
    });
    const folded = applyOperatorFold(start, { items: ['方巾'], signature: 'op-sig', signedAt: '2027-01-01T10:00:00+08:00' });
    assert.equal(folded.items[0].item, '方巾');
    assert.equal(folded.items[0].foldedQty, 4);
    assert.equal(folded.items[0].operatorSignature, 'op-sig');
    const returned = returnWashItem(folded, { item: '方巾', qty: 1, reason: '髒污', at: '2027-01-01T11:00:00+08:00' });
    assert.equal(returned.items[0].foldedQty, 3);
    assert.equal(returned.items[0].rewashQty, 1);
    const columns = foldBoardColumns([returned], '', '2027-01-01');
    assert.deepEqual(columns[0].sections[0].rows.map(row => [row.item, row.kind, row.qty]), [['方巾', 'folded', 3], ['方巾', 'rewash', 1]]);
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
