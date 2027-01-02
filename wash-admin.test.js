import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryDocId } from './special-inventory.js';
import {
    WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING, WASH_STATUS_VOIDED, BOSS_ADMIN_SESSION_KEY,
} from './wash-config.js';
import {
    applyFoldWriteback, moveWashWriteback, reverseWashWriteback, subtractWashInventoryRecord,
} from './wash-inventory.js';
import {
    applyAdminPlanToMemory, canOpenWashAdmin, filterWashRecords, markBossAdminVisit,
    planFoldedEdit, planPendingEdit, planResetOperator, planRestore, planUnfolder, planVoid,
} from './wash-admin.js';
import { pendingFoldCards, foldedHistoryCards } from './wash-flow.js';

const pending = {
    id: 'wash-1',
    baseName: '驛館',
    department: '房務',
    hotel: '驛館 房務',
    items: [{ item: '羽毛被', qty: 4 }, { item: '枕頭', qty: 8 }],
    status: WASH_STATUS_PENDING,
    washDate: '2027-01-01',
    washSignedAt: '2027-01-01T08:00:00+08:00',
};

const folded = {
    ...pending,
    status: WASH_STATUS_FOLDED,
    foldSignature: 'fold-sig',
    foldSignedAt: '2027-01-01T16:00:00+08:00',
    foldOperatorSignature: 'fold-sig',
    foldOperatorSignedAt: '2027-01-01T16:00:00+08:00',
    foldShipperSignature: 'ship-sig',
    foldShipperSignedAt: '2027-01-01T16:01:00+08:00',
    foldDate: '2027-01-01',
};

function inventoryAfterFold(wash = folded, start = {}) {
    const inventoryById = new Map(Object.entries(start));
    const result = applyFoldWriteback({
        wash: { ...wash, status: WASH_STATUS_PENDING },
        inventoryById,
        foldSignature: wash.foldOperatorSignature || wash.foldSignature,
        foldSignedAt: wash.foldSignedAt,
        foldOperatorSignature: wash.foldOperatorSignature || wash.foldSignature,
        foldOperatorSignedAt: wash.foldOperatorSignedAt || wash.foldSignedAt,
        foldShipperSignature: wash.foldShipperSignature,
        foldShipperSignedAt: wash.foldShipperSignedAt,
        foldDate: wash.foldDate,
    });
    for (const write of result.inventoryWrites) inventoryById.set(write.id, write.data);
    return inventoryById;
}

test('reverse write-back subtracts the folded qty and removes the wash id', () => {
    const inventoryById = inventoryAfterFold(folded, {
        [inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')]: {
            date: '2027-01-01', hotel: '驛館 房務', item: '羽毛被', count: '3', washSourceIds: ['older'],
        },
    });
    assert.equal(inventoryById.get(inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')).count, '7');
    const reversed = reverseWashWriteback({ wash: folded, inventoryById });
    const duvet = reversed.writes.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    assert.equal(duvet.data.count, '3');
    assert.deepEqual(duvet.data.washSourceIds, ['older']);
    const pillow = reversed.writes.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '枕頭'));
    assert.equal(pillow.data.count, '0');
    assert.deepEqual(pillow.data.washSourceIds, []);
});

test('reverse write-back is a no-op when the wash id is already gone', () => {
    const inventoryById = inventoryAfterFold();
    const first = reverseWashWriteback({ wash: folded, inventoryById });
    const after = new Map(inventoryById);
    for (const write of first.writes) after.set(write.id, write.data);
    const second = reverseWashWriteback({ wash: folded, inventoryById: after });
    assert.equal(second.writes.every(write => write.alreadyApplied), true);
    assert.equal(second.changes.every(change => change.delta === 0), true);
    assert.equal(after.get(inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')).count, '0');
});

test('count never goes below 0 and the clamp is reported', () => {
    const result = subtractWashInventoryRecord({
        date: '2027-01-01', hotel: '驛館 房務', item: '羽毛被', count: '2', washSourceIds: ['wash-1'],
    }, { sourceId: 'wash-1', qty: 4, item: '羽毛被', date: '2027-01-01', hotel: '驛館 房務' });
    assert.equal(result.after, 0);
    assert.equal(result.clamped, true);
    assert.match(result.warning, /扣到 0/);
    assert.equal(result.data.count, '0');
});

test('moving a folded record subtracts the old doc and adds the new hotel doc', () => {
    const inventoryById = inventoryAfterFold(folded, {
        [inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')]: {
            date: '2027-01-01', hotel: '驛館 房務', item: '羽毛被', count: '3', doubleCount: '3', washSourceIds: ['older'],
        },
        [inventoryDocId('2027-01-01', '日航 房務', '羽毛被')]: {
            date: '2027-01-01', hotel: '日航 房務', item: '羽毛被', count: '1', washSourceIds: [],
        },
    });
    const moved = moveWashWriteback({
        oldWash: folded,
        newWash: { ...folded, baseName: '日航', hotel: '日航 房務' },
        inventoryById,
        signature: 'fold-sig',
        timestamp: folded.foldSignedAt,
    });
    const oldDuvet = moved.writes.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    const newDuvet = moved.writes.find(write => write.id === inventoryDocId('2027-01-01', '日航 房務', '羽毛被'));
    const oldPillow = moved.writes.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '枕頭'));
    const newPillow = moved.writes.find(write => write.id === inventoryDocId('2027-01-01', '日航 房務', '枕頭'));
    assert.equal(oldDuvet.data.count, '3');
    assert.deepEqual(oldDuvet.data.washSourceIds, ['older']);
    assert.equal(oldDuvet.data.doubleCount, '3');
    assert.equal(newDuvet.data.count, '5');
    assert.deepEqual(newDuvet.data.washSourceIds, ['wash-1']);
    assert.equal(oldPillow.data.count, '0');
    assert.equal(newPillow.data.count, '8');
});

test('editing folded qty on the same doc subtracts old then adds new', () => {
    const inventoryById = inventoryAfterFold(folded, {
        [inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')]: {
            date: '2027-01-01', hotel: '驛館 房務', item: '羽毛被', count: '3', washSourceIds: [],
        },
    });
    const moved = moveWashWriteback({
        oldWash: folded,
        newWash: { ...folded, items: [{ item: '羽毛被', qty: 6 }, { item: '枕頭', qty: 8 }] },
        inventoryById,
        signature: 'fold-sig',
        timestamp: folded.foldSignedAt,
    });
    const duvet = moved.writes.find(write => write.id === inventoryDocId('2027-01-01', '驛館 房務', '羽毛被'));
    assert.equal(duvet.data.count, '9');
    assert.deepEqual(duvet.data.washSourceIds, ['wash-1']);
});

test('voiding a folded record writes the reverse plan once', () => {
    const inventoryById = inventoryAfterFold();
    const first = planVoid({
        wash: folded, inventoryById, reason: '數量打錯', actor: '老闆', at: '2027-01-01T18:00:00+08:00',
    });
    assert.equal(first.alreadyDone, false);
    assert.equal(first.washPatch.status, WASH_STATUS_VOIDED);
    assert.match(first.confirmText, /布品登記將改成/);
    const memory = applyAdminPlanToMemory({ wash: folded, inventoryById, plan: first });
    const second = planVoid({
        wash: memory.wash, inventoryById: memory.inventoryById, reason: '再作廢', actor: '老闆', at: 't2',
    });
    assert.equal(second.alreadyDone, true);
    assert.equal(memory.inventoryById.get(inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')).count, '0');
});

test('undo ship reverses write-back and keeps operator ticks', () => {
    const inventoryById = inventoryAfterFold();
    const plan = planUnfolder({
        wash: folded, inventoryById, actor: '老闆', at: '2027-01-01T18:00:00+08:00',
    });
    const memory = applyAdminPlanToMemory({ wash: folded, inventoryById, plan });
    assert.equal(memory.wash.status, WASH_STATUS_PARTIAL);
    assert.equal(memory.wash.foldShipperSignature, '');
    assert.equal(memory.wash.foldShipperSignedAt, '');
    assert.equal(memory.wash.items.every(line => line.foldedQty === line.qty), true);
    assert.equal(memory.inventoryById.get(inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')).count, '0');
    const again = planUnfolder({
        wash: memory.wash, inventoryById: memory.inventoryById, actor: '老闆', at: 't2',
    });
    assert.equal(again.alreadyDone, true);
});

test('restoring a folded void re-applies write-back without doubling', () => {
    const inventoryById = inventoryAfterFold();
    const voided = applyAdminPlanToMemory({
        wash: folded,
        inventoryById,
        plan: planVoid({ wash: folded, inventoryById, reason: '誤觸', actor: '老闆', at: 't1' }),
    });
    const restored = planRestore({
        wash: voided.wash, inventoryById: voided.inventoryById, actor: '老闆', at: 't2',
    });
    const memory = applyAdminPlanToMemory({ wash: voided.wash, inventoryById: voided.inventoryById, plan: restored });
    assert.equal(memory.wash.status, WASH_STATUS_FOLDED);
    assert.equal(memory.inventoryById.get(inventoryDocId('2027-01-01', '驛館 房務', '羽毛被')).count, '4');
    const again = applyFoldWriteback({
        wash: { ...memory.wash, status: WASH_STATUS_PENDING },
        inventoryById: memory.inventoryById,
        foldSignature: 'fold-sig',
        foldSignedAt: folded.foldSignedAt,
        foldOperatorSignature: 'fold-sig',
        foldOperatorSignedAt: folded.foldOperatorSignedAt,
        foldShipperSignature: 'ship-sig',
        foldShipperSignedAt: folded.foldShipperSignedAt,
        foldDate: folded.foldDate,
    });
    assert.equal(again.inventoryWrites[0].alreadyApplied, true);
    assert.equal(again.inventoryWrites[0].data.count, '4');
});

test('pending edit does not touch inventory', () => {
    const plan = planPendingEdit({
        wash: pending,
        next: { baseName: '日航', department: '房務', hotel: '日航 房務', items: [{ item: '羽毛被', qty: 1 }] },
        actor: '老闆',
        at: 't1',
    });
    assert.deepEqual(plan.inventoryWrites, []);
    assert.match(plan.confirmText, /布品登記不會變/);
    assert.equal(plan.washPatch.hotel, '日航 房務');
});

test('folded edit confirm text lists each 布品登記 change', () => {
    const inventoryById = inventoryAfterFold();
    const plan = planFoldedEdit({
        wash: folded,
        next: { baseName: '日航', department: '房務', hotel: '日航 房務', items: folded.items },
        inventoryById,
        actor: '老闆',
        at: 't1',
    });
    assert.match(plan.confirmText, /驛館 房務/);
    assert.match(plan.confirmText, /日航 房務/);
    assert.equal(plan.washPatch.audit.at(-1).action, '修改已折疊');
});

test('admin list is newest first and filters hotel, department, status, date', () => {
    const rows = [
        pending,
        { ...folded, id: 'wash-2', baseName: '日航', department: '房務', hotel: '日航 房務', washDate: '2026-12-30', washSignedAt: '2026-12-30T09:00:00+08:00' },
        { ...pending, id: 'wash-3', status: WASH_STATUS_VOIDED, washDate: '2027-01-01', washSignedAt: '2027-01-01T10:00:00+08:00' },
    ];
    assert.deepEqual(filterWashRecords(rows).map(row => row.id), ['wash-3', 'wash-1', 'wash-2']);
    assert.deepEqual(filterWashRecords(rows, { hotel: '驛館', status: WASH_STATUS_PENDING }).map(row => row.id), ['wash-1']);
    assert.deepEqual(filterWashRecords(rows, { start: '2027-01-01', end: '2027-01-01' }).map(row => row.id), ['wash-3', 'wash-1']);
});

test('voided records stay off the staff fold lists', () => {
    const rows = [
        pending,
        folded,
        { ...pending, id: 'void-pending', status: WASH_STATUS_VOIDED, deleted: true },
        { ...folded, id: 'void-folded', status: WASH_STATUS_VOIDED, deleted: true },
    ];
    assert.deepEqual(pendingFoldCards(rows).map(row => row.id), ['wash-1']);
    assert.deepEqual(foldedHistoryCards(rows).map(row => row.id), ['wash-1']);
});

test('staff fold write-back refuses a voided record', () => {
    assert.throws(() => applyFoldWriteback({
        wash: { ...pending, status: WASH_STATUS_VOIDED },
        foldSignature: 'sig',
        foldOperatorSignature: 'sig',
        foldShipperSignature: 'ship',
        foldSignedAt: 't',
        foldDate: '2027-01-01',
    }), /作廢/);
});

test('reset operator clears ticks and keeps rewash qty', () => {
    const partial = {
        ...pending,
        status: WASH_STATUS_PARTIAL,
        items: [
            { item: '羽毛被', qty: 4, foldedQty: 4, operatorSignature: 'op-sig', operatorSignedAt: '2027-01-01T10:00:00+08:00' },
            { item: '枕頭', qty: 8, foldedQty: 6, rewashQty: 2, reworkCount: 1, rewashReason: '髒污', operatorSignature: 'op-sig', operatorSignedAt: '2027-01-01T10:00:00+08:00' },
        ],
        foldOperatorSignature: 'op-sig',
        foldOperatorSignedAt: '2027-01-01T10:00:00+08:00',
    };
    const plan = planResetOperator({ wash: partial, actor: '老闆', at: '2027-01-01T18:10:00+08:00' });
    assert.equal(plan.washPatch.items[0].foldedQty, 0);
    assert.equal(plan.washPatch.items[1].foldedQty, 0);
    assert.equal(plan.washPatch.items[1].rewashQty, 2);
    assert.equal(plan.washPatch.status, WASH_STATUS_PARTIAL);
    assert.equal(plan.inventoryWrites.length, 0);
});

test('undo fold also clears a legacy single fold signature', () => {
    const legacy = {
        ...folded,
        foldOperatorSignature: '',
        foldOperatorSignedAt: '',
        foldShipperSignature: '',
        foldShipperSignedAt: '',
        foldSignature: 'old-sig',
    };
    const inventoryById = inventoryAfterFold({ ...legacy, foldShipperSignature: 'legacy-restore' });
    const plan = planUnfolder({
        wash: legacy, inventoryById, actor: '老闆', at: '2027-01-01T18:00:00+08:00',
    });
    assert.equal(plan.washPatch.foldShipperSignature, '');
    assert.equal(plan.washPatch.items.every(line => line.foldedQty === line.qty), true);
    assert.equal(plan.washPatch.status, WASH_STATUS_PARTIAL);
});

test('staff pages do not link to the wash admin', async () => {
    const fs = await import('node:fs');
    for (const file of ['index.html', 'wash.html', 'wash-fold.html']) {
        const html = fs.readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
        assert.equal(html.includes('wash-admin.html'), false, file);
    }
    const admin = fs.readFileSync(new URL('./boss_admin.html', import.meta.url), 'utf8');
    assert.equal(admin.includes('wash-admin.html'), true);
    assert.equal(admin.includes("localStorage.setItem('baiqi_boss_admin_session', '1')"), true);
    const fold = fs.readFileSync(new URL('./wash-fold.html', import.meta.url), 'utf8');
    assert.equal(fold.includes('作業人'), true);
    assert.equal(fold.includes('出貨人'), true);
    assert.equal(fold.includes('signCanvas'), true);
    assert.equal(fold.includes('出貨人簽名'), true);
    assert.equal(fold.includes('一項簽一項'), true);
    assert.equal(fold.includes('operatorSignBtn'), false);
    assert.equal(fold.includes('openOperatorSign'), true);
    assert.equal(fold.includes('itemPopup'), true);
    const washPage = fs.readFileSync(new URL('./wash.html', import.meta.url), 'utf8');
    assert.equal(washPage.includes('[...WASH_ITEMS, ...extraItems]'), true);
    const washAdmin = fs.readFileSync(new URL('./wash-admin.html', import.meta.url), 'utf8');
    assert.equal(washAdmin.includes('WASH_ITEMS.includes(line.item)'), true);
    assert.equal(washAdmin.includes('record.department'), true);
    assert.equal(washPage.includes('找不到品項？今日臨時新增'), true);
    assert.equal(washPage.includes('打字或點箭頭'), true);
    assert.equal(washAdmin.includes('作業人簽名'), true);
    assert.equal(washAdmin.includes('出貨人簽名'), true);
    assert.equal(washAdmin.includes('exportWashExcel'), true);
    const home = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
    const homeLinks = home.slice(home.indexOf('id="homeView"'), home.indexOf('id="hotelGrid"'));
    assert.equal(homeLinks.includes('href="wash.html"'), false);
    assert.equal(homeLinks.includes('href="wash-fold.html"'), true);
    assert.equal(homeLinks.includes('>折疊</a>'), true);
    assert.equal(admin.includes('href="wash.html"'), true);
    assert.equal(fold.includes('退回洗滌'), false);
    assert.equal(fold.includes('data-return'), false);
    assert.equal(fold.includes('重洗完成'), true);
    assert.equal(fold.includes('重洗中'), true);
});

test('wash admin stays closed until the boss admin page has been opened', () => {
    const store = new Map();
    const storage = {
        getItem: key => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
    };
    assert.equal(canOpenWashAdmin({ storage }), false);
    assert.equal(canOpenWashAdmin({ mock: true, storage }), true);
    markBossAdminVisit(storage);
    assert.equal(store.get(BOSS_ADMIN_SESSION_KEY), '1');
    assert.equal(canOpenWashAdmin({ storage }), true);
});
