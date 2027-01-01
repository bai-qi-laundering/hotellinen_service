// 折疊簽名後寫回布品登記。欄位跟特處辦公室送出相同：寫 count（現場數量），
// 不加 doubleCount（複點數量）。同一張洗滌單用 washSourceIds 防止連點重複加總。

import { inventoryDocId } from './special-inventory.js';
import { WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING, WASH_STATUS_VOIDED, recordReadyForShip } from './wash-config.js';

export { inventoryDocId };

export function qtyNumber(value) {
    if (value === '' || value == null) return 0;
    const qty = Number(value);
    if (!Number.isFinite(qty)) throw new Error('盤點數量格式不正確，沒有覆蓋舊數量');
    return qty;
}

export function buildWashInventoryWrites(record, { date, signature, timestamp } = {}) {
    if (!signature) throw new Error('請先簽名');
    if (!timestamp) throw new Error('缺少折疊時間');
    if (!date) throw new Error('缺少折疊日期');
    const hotel = String(record?.hotel || '').trim();
    const sourceId = String(record?.id || '').trim();
    if (!hotel) throw new Error('缺少盤點飯店名稱');
    if (!sourceId) throw new Error('缺少洗滌單編號');
    const writes = [];
    for (const line of record.items || []) {
        const item = String(line?.item || '').trim();
        const qty = Number(line?.qty);
        if (!item || !Number.isFinite(qty) || qty <= 0) continue;
        writes.push({
            id: inventoryDocId(date, hotel, item),
            date,
            hotel,
            item,
            count: String(qty),
            washSourceIds: [sourceId],
            signature,
            timestamp,
        });
    }
    if (!writes.length) throw new Error('這張洗滌單沒有可寫入的數量');
    return writes;
}

export function mergeWashInventoryRecord(existing, incoming) {
    if (!existing) return incoming;
    const known = new Set(existing.washSourceIds || []);
    const incomingIds = incoming.washSourceIds || [];
    if (incomingIds.some(id => known.has(id))) {
        return {
            ...existing,
            date: existing.date || incoming.date,
            hotel: existing.hotel || incoming.hotel,
            item: existing.item || incoming.item,
            washSourceIds: [...known],
            alreadyApplied: true,
        };
    }
    const previous = qtyNumber(existing.count);
    return {
        ...incoming,
        count: String(previous + Number(incoming.count)),
        washSourceIds: [...known, ...incomingIds],
        note: existing.note || incoming.note || '',
        doubleCount: existing.doubleCount,
        doubleSignature: existing.doubleSignature,
        doubleSignDate: existing.doubleSignDate,
        signature: incoming.signature || existing.signature || '',
    };
}

export function applyFoldWriteback({
    wash, inventoryById = new Map(),
    foldSignature, foldSignedAt,
    foldOperatorSignature, foldOperatorSignedAt,
    foldShipperSignature, foldShipperSignedAt,
    foldDate, requireShipper = true, requireOperatorReady = false,
} = {}) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status === WASH_STATUS_FOLDED) {
        return { alreadyDone: true, washPatch: null, inventoryWrites: [] };
    }
    if (wash.status === WASH_STATUS_VOIDED || wash.deleted) throw new Error('這張單已作廢');
    if (wash.status !== WASH_STATUS_PENDING && wash.status !== WASH_STATUS_PARTIAL) throw new Error('這張單不是待折疊');
    if (requireOperatorReady && !recordReadyForShip(wash)) throw new Error('作業人還沒折完，或還有重洗');
    const operator = String(foldOperatorSignature || foldSignature || '').trim();
    const operatorAt = foldOperatorSignedAt || foldSignedAt || '';
    const shipper = String(foldShipperSignature || '').trim();
    const shipperAt = foldShipperSignedAt || foldSignedAt || operatorAt;
    if (!operator) throw new Error('請作業人先簽名');
    if (requireShipper && !shipper) throw new Error('請出貨人先簽名');
    if (!operatorAt) throw new Error('缺少折疊時間');
    if (!foldDate) throw new Error('缺少折疊日期');
    const completedAt = shipper ? shipperAt : operatorAt;
    const incoming = buildWashInventoryWrites(wash, {
        date: foldDate,
        signature: operator,
        timestamp: completedAt,
    });
    const inventoryWrites = incoming.map(record => {
        const merged = mergeWashInventoryRecord(inventoryById.get(record.id) || null, record);
        const { alreadyApplied, ...fields } = merged;
        for (const key of Object.keys(fields)) {
            if (fields[key] === undefined) delete fields[key];
        }
        return { id: record.id, alreadyApplied: !!alreadyApplied, data: fields };
    });
    return {
        alreadyDone: false,
        washPatch: {
            status: WASH_STATUS_FOLDED,
            foldOperatorSignature: operator,
            foldOperatorSignedAt: operatorAt,
            foldShipperSignature: shipper,
            foldShipperSignedAt: shipper ? shipperAt : '',
            foldSignature: operator,
            foldSignedAt: completedAt,
            foldDate,
        },
        inventoryWrites,
    };
}

function cloneInventory(existing) {
    return existing ? { ...existing, washSourceIds: [...(existing.washSourceIds || [])] } : null;
}

function inventoryLineIds(record) {
    const date = String(record?.foldDate || '').trim();
    const hotel = String(record?.hotel || '').trim();
    const ids = [];
    for (const line of record?.items || []) {
        const item = String(line?.item || '').trim();
        const qty = Number(line?.qty);
        if (!date || !hotel || !item || !Number.isFinite(qty) || qty <= 0) continue;
        ids.push(inventoryDocId(date, hotel, item));
    }
    return ids;
}

export function washInventoryDocIds(record) {
    return [...new Set(inventoryLineIds(record))];
}

export function applyFoldGroupWriteback({ washes, inventoryById = new Map(), ...foldPayload } = {}) {
    if (!washes?.length) throw new Error('找不到這張洗滌單');
    let map = new Map(inventoryById);
    const washPatches = [];
    const touched = new Set();
    for (const wash of washes) {
        const result = applyFoldWriteback({ wash, inventoryById: map, ...foldPayload });
        if (result.alreadyDone) continue;
        washPatches.push({ id: wash.id, washPatch: result.washPatch });
        for (const write of result.inventoryWrites) {
            if (write?.data) map.set(write.id, write.data);
            touched.add(write.id);
        }
    }
    if (!washPatches.length) {
        return { alreadyDone: true, washPatches: [], inventoryWrites: [] };
    }
    return {
        alreadyDone: false,
        washPatches,
        inventoryWrites: [...touched].map(id => ({ id, data: map.get(id) })).filter(write => write.data),
    };
}

export function applyShipGroupWriteback({ washes, inventoryById = new Map(), ...foldPayload } = {}) {
    for (const wash of washes || []) {
        if (wash.status === WASH_STATUS_FOLDED) continue;
        if (!recordReadyForShip(wash)) throw new Error('作業人還沒折完，或還有重洗');
        const operator = (wash.items || []).map(line => line.operatorSignature).find(Boolean) || wash.foldOperatorSignature || wash.foldSignature;
        if (!operator) throw new Error('請作業人先簽名');
    }
    const operator = (washes || []).flatMap(wash => (wash.items || []).map(line => line.operatorSignature)).find(Boolean)
        || foldPayload.foldOperatorSignature || foldPayload.foldSignature;
    const operatorAt = (washes || []).flatMap(wash => (wash.items || []).map(line => line.operatorSignedAt)).filter(Boolean).sort().at(-1)
        || foldPayload.foldOperatorSignedAt || foldPayload.foldSignedAt;
    return applyFoldGroupWriteback({
        washes,
        inventoryById,
        ...foldPayload,
        foldOperatorSignature: operator,
        foldOperatorSignedAt: operatorAt,
        foldSignature: operator,
        requireOperatorReady: true,
    });
}

export function washGroupInventoryDocIds(washes, foldDate) {
    const ids = new Set();
    for (const wash of washes || []) {
        for (const id of washInventoryDocIds({ ...wash, foldDate: foldDate || wash.foldDate })) ids.add(id);
    }
    return [...ids];
}

export function subtractWashInventoryRecord(existing, { sourceId, qty, item, date, hotel } = {}) {
    const id = inventoryDocId(date, hotel, item);
    if (!existing) {
        return {
            id,
            data: null,
            skipped: true,
            alreadyReversed: false,
            clamped: false,
            before: 0,
            after: 0,
            warning: `找不到布品登記 ${date} ${hotel} ${item}，沒有扣回數量`,
        };
    }
    const known = new Set(existing.washSourceIds || []);
    const before = qtyNumber(existing.count);
    if (!known.has(sourceId)) {
        return {
            id,
            data: cloneInventory(existing),
            skipped: true,
            alreadyReversed: true,
            clamped: false,
            before,
            after: before,
            warning: '',
        };
    }
    const raw = before - Number(qty);
    const clamped = raw < 0;
    const after = Math.max(0, raw);
    known.delete(sourceId);
    const data = {
        ...existing,
        date: existing.date || date,
        hotel: existing.hotel || hotel,
        item: existing.item || item,
        count: String(after),
        washSourceIds: [...known],
    };
    return {
        id,
        data,
        skipped: false,
        alreadyReversed: false,
        clamped,
        before,
        after,
        warning: clamped ? `${hotel} ${item} 現場數量不足，已扣到 0（原 ${before}，應扣 ${qty}）` : '',
    };
}

export function reverseWashWriteback({ wash, inventoryById = new Map() }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    const sourceId = String(wash.id || '').trim();
    const date = String(wash.foldDate || '').trim();
    const hotel = String(wash.hotel || '').trim();
    if (!sourceId) throw new Error('缺少洗滌單編號');
    if (!date) throw new Error('缺少折疊日期');
    if (!hotel) throw new Error('缺少盤點飯店名稱');
    const writes = [];
    const warnings = [];
    const changes = [];
    for (const line of wash.items || []) {
        const item = String(line?.item || '').trim();
        const qty = Number(line?.qty);
        if (!item || !Number.isFinite(qty) || qty <= 0) continue;
        const id = inventoryDocId(date, hotel, item);
        const result = subtractWashInventoryRecord(inventoryById.get(id) || null, {
            sourceId, qty, item, date, hotel,
        });
        if (result.warning) warnings.push(result.warning);
        changes.push({
            id,
            date,
            hotel,
            item,
            before: result.before,
            after: result.after,
            delta: result.after - result.before,
            clamped: result.clamped,
            skipped: result.skipped,
            alreadyReversed: result.alreadyReversed,
        });
        if (result.data) writes.push({ id, alreadyApplied: result.alreadyReversed, data: result.data });
    }
    return { writes, warnings, changes };
}

function applyWritesToMap(inventoryById, writes) {
    const next = new Map(inventoryById);
    for (const write of writes) {
        if (write?.data) next.set(write.id, write.data);
    }
    return next;
}

function addWashWriteback({ wash, inventoryById, signature, timestamp, date }) {
    const incoming = buildWashInventoryWrites(wash, { date, signature, timestamp });
    const writes = [];
    const changes = [];
    for (const record of incoming) {
        const existing = inventoryById.get(record.id) || null;
        const before = existing ? qtyNumber(existing.count) : 0;
        const merged = mergeWashInventoryRecord(existing, record);
        const { alreadyApplied, ...fields } = merged;
        for (const key of Object.keys(fields)) {
            if (fields[key] === undefined) delete fields[key];
        }
        const after = qtyNumber(fields.count);
        writes.push({ id: record.id, alreadyApplied: !!alreadyApplied, data: fields });
        changes.push({
            id: record.id,
            date: record.date,
            hotel: record.hotel,
            item: record.item,
            before,
            after,
            delta: after - before,
            clamped: false,
            skipped: !!alreadyApplied,
            alreadyApplied: !!alreadyApplied,
        });
    }
    return { writes, changes };
}

export function moveWashWriteback({
    oldWash, newWash, inventoryById = new Map(), signature, timestamp,
} = {}) {
    if (!oldWash) throw new Error('找不到這張洗滌單');
    if (!newWash) throw new Error('缺少修改後的洗滌單');
    const foldDate = String(oldWash.foldDate || newWash.foldDate || '').trim();
    if (!foldDate) throw new Error('缺少折疊日期');
    const reversed = reverseWashWriteback({ wash: { ...oldWash, foldDate }, inventoryById });
    const afterReverse = applyWritesToMap(inventoryById, reversed.writes);
    const added = addWashWriteback({
        wash: { ...newWash, id: oldWash.id, foldDate },
        inventoryById: afterReverse,
        signature: signature || oldWash.foldOperatorSignature || oldWash.foldSignature || 'admin',
        timestamp: timestamp || oldWash.foldShipperSignedAt || oldWash.foldSignedAt || oldWash.foldOperatorSignedAt || '',
        date: foldDate,
    });
    const finalById = applyWritesToMap(afterReverse, added.writes);
    const touched = new Set([
        ...reversed.writes.map(write => write.id),
        ...added.writes.map(write => write.id),
    ]);
    const writes = [...touched].map(id => ({
        id,
        data: finalById.get(id),
        alreadyApplied: false,
    })).filter(write => write.data);
    const beforeById = new Map();
    for (const id of touched) {
        const existing = inventoryById.get(id);
        beforeById.set(id, existing ? qtyNumber(existing.count) : 0);
    }
    const changes = [...touched].map(id => {
        const data = finalById.get(id) || {};
        const before = beforeById.get(id) || 0;
        const after = data.count == null ? before : qtyNumber(data.count);
        const reverseChange = reversed.changes.find(row => row.id === id);
        return {
            id,
            date: data.date || reverseChange?.date || foldDate,
            hotel: data.hotel || reverseChange?.hotel || '',
            item: data.item || reverseChange?.item || '',
            before,
            after,
            delta: after - before,
            clamped: !!reverseChange?.clamped,
        };
    });
    return {
        writes,
        changes,
        warnings: reversed.warnings,
        reverse: reversed,
        add: added,
    };
}

export function formatInventoryChange(change) {
    const sign = change.delta > 0 ? `＋${change.delta}` : (change.delta < 0 ? `－${Math.abs(change.delta)}` : '0');
    const clamp = change.clamped ? '（數量不足，已扣到 0）' : '';
    return `${change.date}／${change.hotel}／${change.item}：現場數量 ${change.before} → ${change.after}（${sign}）${clamp}`;
}
