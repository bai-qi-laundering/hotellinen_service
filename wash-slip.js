// 同一天、同一飯店、同一部門只留一張洗滌單。
// 還沒出貨可以覆蓋。作業人已折的品項，數量沒變就保留勾選；數量變了或新品項回到未折。
// 重洗：數量沒變就保留重洗列；數量變了，該品項整筆回到未折，重洗數量清掉，舊的重工紀錄留著。

import {
    WASH_ITEMS, WASH_STATUS_PENDING, WASH_STATUS_VOIDED,
    washFoldStatus, washItemFoldedQty, washItemRewashQty, washRecordShipped,
} from './wash-config.js';
import { washRecordDate } from './wash-flow.js';

export function washSlipId(date, baseName, department) {
    const clean = value => String(value || '').trim().replace(/[\/\\?%*:|"<>#]/g, '-');
    return `wash_${clean(date)}_${clean(baseName)}_${clean(department)}`;
}

export function activeWashSlips(records, date, baseName, department) {
    return (records || [])
        .filter(record => record && !record.deleted && record.status !== WASH_STATUS_VOIDED)
        .filter(record => washRecordDate(record) === date && record.baseName === baseName && record.department === department)
        .slice()
        .sort((a, b) => String(a.washSignedAt || '').localeCompare(String(b.washSignedAt || ''))
            || String(a.id || '').localeCompare(String(b.id || '')));
}

export function latestWashSlip(records, date, baseName, department) {
    const rows = activeWashSlips(records, date, baseName, department);
    return {
        latest: rows.length ? rows[rows.length - 1] : null,
        olderCount: Math.max(0, rows.length - 1),
    };
}

export function washSlipShipped(record) {
    return washRecordShipped(record) || !!record?.foldShipperSignature;
}

function itemProgress(record, line) {
    return washItemFoldedQty(record, line) > 0 || washItemRewashQty(line) > 0;
}

export function washSlipHasFoldProgress(record) {
    return (record?.items || []).some(line => itemProgress(record, line));
}

function snapshotSlip(record) {
    if (!record) return null;
    return {
        baseName: record.baseName || '',
        department: record.department || '',
        hotel: record.hotel || '',
        items: (record.items || []).map(line => ({
            item: line.item,
            qty: Number(line.qty),
            foldedQty: washItemFoldedQty(record, line),
            rewashQty: washItemRewashQty(line),
        })),
        status: record.status || '',
        washSignedAt: record.washSignedAt || '',
    };
}

function keptLine(record, line, qty) {
    return {
        ...line,
        item: line.item,
        qty,
        foldedQty: washItemFoldedQty(record, line),
        rewashQty: washItemRewashQty(line),
    };
}

function resetLine(line, qty) {
    const next = { item: line.item, qty };
    if (line.reworkHistory?.length) next.reworkHistory = line.reworkHistory;
    if (line.reworkCount) next.reworkCount = line.reworkCount;
    return next;
}

export function planWashSave({
    existing = null, id, baseName, department, hotel, items, washSignature, washSignedAt, washDate,
} = {}) {
    if (!baseName) throw new Error('請選擇飯店');
    if (!department) throw new Error('請選擇部門');
    if (!hotel) throw new Error('缺少盤點飯店名稱');
    if (!washSignature) throw new Error('請先簽名');
    if (!washSignedAt) throw new Error('缺少洗滌時間');
    if (!items?.length) throw new Error('請至少填一項大於 0 的數量');
    if (existing && washSlipShipped(existing)) {
        throw new Error('這張單已經出貨並寫回布品登記。請到洗滌登記後台更正。');
    }

    const previous = new Map((existing?.items || []).map(line => [line.item, line]));
    const keepFold = !!(existing && washSlipHasFoldProgress(existing));
    const nextItems = items.map(line => {
        const qty = Number(line.qty);
        const old = previous.get(line.item);
        if (keepFold && old && Number(old.qty) === qty) return keptLine(existing, old, qty);
        if (old) return resetLine(old, qty);
        return { item: line.item, qty };
    });

    const record = {
        ...(existing || {}),
        id: existing?.id || id || washSlipId(washDate, baseName, department),
        baseName,
        department,
        hotel,
        items: nextItems,
        washSignature,
        washSignedAt,
        washDate,
        foldDate: existing?.foldDate || '',
        deleted: false,
    };
    if (!keepFold) {
        record.foldSignature = '';
        record.foldSignedAt = '';
        record.foldOperatorSignature = '';
        record.foldOperatorSignedAt = '';
        record.foldShipperSignature = '';
        record.foldShipperSignedAt = '';
        record.status = WASH_STATUS_PENDING;
    } else {
        const stillFolded = nextItems.some(line => washItemFoldedQty(record, line) > 0 || washItemRewashQty(line) > 0);
        if (!stillFolded) {
            record.foldOperatorSignature = '';
            record.foldOperatorSignedAt = '';
            record.foldSignature = '';
            record.foldSignedAt = '';
        }
        record.status = washFoldStatus(record);
    }

    if (existing) {
        const audit = Array.isArray(existing.audit) ? existing.audit.slice() : [];
        audit.push({
            at: washSignedAt,
            actor: '洗滌人員',
            action: '重新登記',
            reason: '',
            before: snapshotSlip(existing),
            after: snapshotSlip(record),
            inventoryChanges: [],
            warnings: [],
        });
        record.audit = audit;
    } else if (!record.audit) {
        record.audit = [];
    }
    return { id: record.id, created: !existing, record };
}

export function prefillWashQty(record) {
    const qtyByItem = {};
    const extraItems = [];
    for (const line of record?.items || []) {
        const item = String(line?.item || '').trim();
        if (!item) continue;
        qtyByItem[item] = String(line.qty ?? '');
        if (!WASH_ITEMS.includes(item) && !extraItems.includes(item)) extraItems.push(item);
    }
    return { qtyByItem, extraItems };
}
