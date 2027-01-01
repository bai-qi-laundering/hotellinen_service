// 折疊簽名後寫回布品登記。欄位跟特處辦公室送出相同：寫 count（現場數量），
// 不加 doubleCount（複點數量）。同一張洗滌單用 washSourceIds 防止連點重複加總。

import { inventoryDocId } from './special-inventory.js';
import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING } from './wash-config.js';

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

export function applyFoldWriteback({ wash, inventoryById = new Map(), foldSignature, foldSignedAt, foldDate }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status === WASH_STATUS_FOLDED) {
        return { alreadyDone: true, washPatch: null, inventoryWrites: [] };
    }
    if (wash.status !== WASH_STATUS_PENDING) throw new Error('這張單不是待折疊');
    if (!foldSignature) throw new Error('請先簽名');
    if (!foldSignedAt) throw new Error('缺少折疊時間');
    if (!foldDate) throw new Error('缺少折疊日期');
    const incoming = buildWashInventoryWrites(wash, {
        date: foldDate,
        signature: foldSignature,
        timestamp: foldSignedAt,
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
            foldSignature,
            foldSignedAt,
            foldDate,
        },
        inventoryWrites,
    };
}
