// 折疊頁卡片：待折疊依洗滌時間由舊到新；已完成可另開來看。

import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING, WASH_STATUS_VOIDED } from './wash-config.js';

export function isActiveWashRecord(record) {
    return !!record && !record.deleted && record.status !== WASH_STATUS_VOIDED;
}

export function washSortKey(record) {
    return String(record?.washSignedAt || record?.createdAt || '');
}

export function washRecordDate(record) {
    return String(record?.washDate || record?.washSignedAt || '').slice(0, 10);
}

export function foldGroupKey(record) {
    return `${washRecordDate(record)}|${record?.baseName || ''}|${record?.department || ''}`;
}

export function daysBetweenIso(later, earlier) {
    const end = Date.parse(`${later}T00:00:00+08:00`);
    const start = Date.parse(`${earlier}T00:00:00+08:00`);
    if (!Number.isFinite(end) || !Number.isFinite(start)) return 0;
    return Math.round((end - start) / 86400000);
}

export function isWashOverdue(record, today) {
    const washDate = washRecordDate(record);
    if (!washDate || !today) return false;
    return daysBetweenIso(today, washDate) > 2;
}

function matchesWashQuery(record, query) {
    const needle = String(query || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    if (!needle) return true;
    const hay = `${record.baseName || ''} ${record.department || ''} ${record.hotel || ''} ${(record.items || []).map(line => line.item).join(' ')}`
        .normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return hay.includes(needle);
}

function sortPendingWash(a, b) {
    return washRecordDate(a).localeCompare(washRecordDate(b))
        || washSortKey(a).localeCompare(washSortKey(b))
        || String(a.id || '').localeCompare(String(b.id || ''));
}

export function pendingFoldCards(records, query = '') {
    return (records || [])
        .filter(record => isActiveWashRecord(record) && record.status === WASH_STATUS_PENDING)
        .filter(record => matchesWashQuery(record, query))
        .slice()
        .sort(sortPendingWash);
}

function sumWashItems(records) {
    const merged = new Map();
    for (const record of records) {
        for (const line of record.items || []) {
            const item = String(line?.item || '').trim();
            const qty = Number(line?.qty);
            if (!item || !Number.isFinite(qty) || qty <= 0) continue;
            merged.set(item, (merged.get(item) || 0) + qty);
        }
    }
    return [...merged.entries()].map(([item, qty]) => ({ item, qty }));
}

export function groupFoldCards(records, { today = '', status = WASH_STATUS_PENDING, newestFirst = false } = {}) {
    const groups = [];
    const index = new Map();
    for (const record of records || []) {
        const key = foldGroupKey(record);
        let group = index.get(key);
        if (!group) {
            group = {
                key,
                washDate: washRecordDate(record),
                baseName: record.baseName || '',
                department: record.department || '',
                hotel: record.hotel || '',
                status,
                records: [],
            };
            index.set(key, group);
            groups.push(group);
        }
        group.records.push(record);
    }
    for (const group of groups) {
        group.records.sort(sortPendingWash);
        group.ids = group.records.map(record => record.id);
        group.items = sumWashItems(group.records);
        group.slipCount = group.records.length;
        group.times = group.records.map(record => record.washSignedAt || '');
        group.earliestWashAt = group.records[0]?.washSignedAt || '';
        group.overdue = isWashOverdue(group, today);
        group.washSignature = group.records.find(record => record.washSignature)?.washSignature || '';
        group.foldOperatorSignature = group.records.find(record => record.foldOperatorSignature || record.foldSignature)?.foldOperatorSignature
            || group.records.find(record => record.foldSignature)?.foldSignature
            || '';
        group.foldShipperSignature = group.records.find(record => record.foldShipperSignature)?.foldShipperSignature || '';
        group.foldSignedAt = group.records.map(record => record.foldSignedAt || '').filter(Boolean).sort().at(-1) || '';
        group.foldDate = group.records.find(record => record.foldDate)?.foldDate || '';
    }
    const direction = newestFirst ? -1 : 1;
    return groups.sort((a, b) => direction * (a.washDate.localeCompare(b.washDate)
        || String(a.earliestWashAt).localeCompare(String(b.earliestWashAt))
        || a.key.localeCompare(b.key)));
}

export function pendingFoldGroups(records, query = '', today = '') {
    return groupFoldCards(pendingFoldCards(records, query), { today, status: WASH_STATUS_PENDING });
}

export function foldedHistoryGroups(records, query = '', today = '') {
    return groupFoldCards(foldedHistoryCards(records, query), { today, status: WASH_STATUS_FOLDED, newestFirst: true });
}

export function foldedHistoryCards(records, query = '') {
    const needle = String(query || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return (records || [])
        .filter(record => isActiveWashRecord(record) && record.status === WASH_STATUS_FOLDED)
        .filter(record => {
            if (!needle) return true;
            const hay = `${record.baseName || ''} ${record.department || ''} ${record.hotel || ''}`
                .normalize('NFKC').replace(/\s+/g, '').toLowerCase();
            return hay.includes(needle);
        })
        .slice()
        .sort((a, b) => String(foldCompletedAt(b)).localeCompare(String(foldCompletedAt(a))) || String(b.id || '').localeCompare(String(a.id || '')));
}

export function foldOperatorSignatureOf(record) {
    return String(record?.foldOperatorSignature || record?.foldSignature || '').trim();
}

export function foldShipperSignatureOf(record) {
    return String(record?.foldShipperSignature || '').trim();
}

export function foldOperatorSignedAtOf(record) {
    return record?.foldOperatorSignedAt || record?.foldSignedAt || '';
}

export function foldShipperSignedAtOf(record) {
    return record?.foldShipperSignedAt || '';
}

export function foldCompletedAt(record) {
    return foldShipperSignedAtOf(record) || record?.foldSignedAt || foldOperatorSignedAtOf(record) || '';
}

export function isLegacyFoldSignature(record) {
    return !record?.foldOperatorSignature && !record?.foldShipperSignature && !!record?.foldSignature;
}

export function buildWashRecord({ id, baseName, department, hotel, items, washSignature, washSignedAt, washDate }) {
    if (!baseName) throw new Error('請選擇飯店');
    if (!department) throw new Error('請選擇部門');
    if (!hotel) throw new Error('缺少盤點飯店名稱');
    if (!washSignature) throw new Error('請先簽名');
    if (!washSignedAt) throw new Error('缺少洗滌時間');
    if (!items?.length) throw new Error('請至少填一項大於 0 的數量');
    return {
        id: id || '',
        baseName,
        department,
        hotel,
        items: items.map(line => ({ item: line.item, qty: Number(line.qty) })),
        washSignature,
        washSignedAt,
        washDate: washDate || '',
        status: WASH_STATUS_PENDING,
        foldSignature: '',
        foldSignedAt: '',
        foldOperatorSignature: '',
        foldOperatorSignedAt: '',
        foldShipperSignature: '',
        foldShipperSignedAt: '',
        foldDate: '',
    };
}
