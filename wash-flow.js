// 折疊頁卡片：待折疊依洗滌時間由舊到新；已完成可另開來看。

import { WASH_STATUS_FOLDED, WASH_STATUS_PENDING, WASH_STATUS_VOIDED } from './wash-config.js';

export function isActiveWashRecord(record) {
    return !!record && !record.deleted && record.status !== WASH_STATUS_VOIDED;
}

export function washSortKey(record) {
    return String(record?.washSignedAt || record?.createdAt || '');
}

export function pendingFoldCards(records, query = '') {
    const needle = String(query || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return (records || [])
        .filter(record => isActiveWashRecord(record) && record.status === WASH_STATUS_PENDING)
        .filter(record => {
            if (!needle) return true;
            const hay = `${record.baseName || ''} ${record.department || ''} ${record.hotel || ''} ${(record.items || []).map(line => line.item).join(' ')}`
                .normalize('NFKC').replace(/\s+/g, '').toLowerCase();
            return hay.includes(needle);
        })
        .slice()
        .sort((a, b) => washSortKey(a).localeCompare(washSortKey(b)) || String(a.id || '').localeCompare(String(b.id || '')));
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
