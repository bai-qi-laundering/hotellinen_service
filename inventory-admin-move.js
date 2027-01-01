// 盤點後台改日期：單據編號是「日期_飯店部門_品項」。
// 已簽名也可以搬。目的日期已有同一飯店部門、同一品項時，要先確認覆蓋，不能默默合併。

export function inventoryDocId(date, hotel, item) {
    return `${date}_${hotel}_${String(item || '').replace(/\//g, '-')}`;
}

export function quantityText(value) {
    if (value === undefined || value === null || String(value).trim() === '') return '未填';
    return String(value).trim();
}

export function settlementQuantity(record) {
    if (!record) return '未填';
    if (record.doubleCount !== undefined && record.doubleCount !== null && String(record.doubleCount).trim() !== '') {
        return String(record.doubleCount).trim();
    }
    return quantityText(record.count);
}

function filled(value) {
    return value !== undefined && value !== null && String(value).trim() !== '';
}

export function recordHasStoredData(record) {
    if (!record || record.item === '_MANUAL_BORDER_') return false;
    return filled(record.count) || filled(record.doubleCount) || filled(record.signature)
        || filled(record.doubleSignature) || filled(record.note);
}

export function departmentOf(hotel) {
    const parts = String(hotel || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length > 1) return parts[parts.length - 1];
    return '房務';
}

export function describeRecord(record, dateFallback = '') {
    const hotel = record?.hotel || '';
    return {
        date: record?.date || dateFallback || '',
        hotel,
        department: departmentOf(hotel),
        item: record?.item || '',
        count: quantityText(record?.count),
        doubleCount: quantityText(record?.doubleCount),
        settlement: settlementQuantity(record),
        signed: !!(record?.signature || record?.doubleSignature),
        signatureLabel: record?.signature || record?.doubleSignature ? '已簽名' : '未簽名',
    };
}

export function conflictSummary(source, target, newDate) {
    return {
        source: describeRecord(source),
        target: describeRecord(target, newDate),
    };
}

export function planDateMove({ sourceId, source, targetId, target, newDate, overwrite = false, now }) {
    if (!source) throw new Error('找不到舊盤點資料，可能已被刪除。');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(newDate || ''))) throw new Error('日期格式錯誤');
    const oldDate = source.date;
    if (!oldDate || newDate === oldDate) throw new Error('日期沒有變更');
    const hotel = source.hotel || '';
    const item = source.item || '';
    const newId = inventoryDocId(newDate, hotel, item);
    const conflict = !!(target && (recordHasStoredData(target) || targetId));
    if (target && recordHasStoredData(target) && !overwrite) {
        const error = new Error('TARGET_CONFLICT');
        error.code = 'TARGET_CONFLICT';
        error.summary = conflictSummary(source, target, newDate);
        throw error;
    }
    const moved = {
        ...source,
        date: newDate,
        hotel,
        item,
        dateMoveLog: [
            ...(Array.isArray(source.dateMoveLog) ? source.dateMoveLog : []),
            {
                from: oldDate,
                to: newDate,
                at: now,
                overwrittenId: target && overwrite ? (targetId || newId) : '',
            },
        ],
        lastDateMove: `從 ${oldDate} 改到 ${newDate}（${now}）`,
    };
    delete moved.docId;
    const backup = target ? {
        originalId: targetId || newId,
        deletedAt: now,
        reason: 'date-move-overwrite',
        replacedBy: newId,
        movedFrom: sourceId,
        record: { ...target },
    } : null;
    return {
        newId,
        moved,
        backup,
        deleteId: sourceId,
        conflict: !!(target && recordHasStoredData(target)),
        hadTarget: !!target,
    };
}

export function backupDocId(originalId, now) {
    const stamp = String(now || '').replace(/[^\d]/g, '') || String(Date.now());
    return `${String(originalId || 'record').replace(/\//g, '-')}__${stamp}`;
}

export function applyDateMove(store, plan, backupId) {
    if (plan.backup) store.deletes[backupId] = plan.backup;
    store.records[plan.newId] = plan.moved;
    if (plan.deleteId !== plan.newId) delete store.records[plan.deleteId];
    return plan.newId;
}

export function restoreDeletedRecord(store, backupId) {
    const backup = store.deletes[backupId];
    if (!backup?.record) throw new Error('找不到這筆覆蓋備份');
    const id = backup.originalId;
    if (store.records[id] && recordHasStoredData(store.records[id])) {
        throw new Error('這個日期已經有盤點資料，請先處理現有單據再撈回');
    }
    store.records[id] = { ...backup.record };
    delete store.deletes[backupId];
    return id;
}

export const INV_MOCK_SIGNATURE = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="60"><path d="M8 40 C40 8, 70 52, 150 18" fill="none" stroke="#1d4ed8" stroke-width="4"/></svg>'
);

export function createInventoryMockStore() {
    const signed = INV_MOCK_SIGNATURE;
    return {
        records: {
            '2026-12-29_媚力泊 房務_床單': {
                date: '2026-12-29',
                hotel: '媚力泊 房務',
                item: '床單',
                count: '18',
                doubleCount: '18',
                signature: signed,
                doubleSignature: signed,
                doubleSignDate: '2026-12-29 16:20:00',
                note: '現場已簽',
                washSourceIds: ['wash-meili-1229'],
                department: '房務',
            },
            '2026-12-29_媚力泊 房務_被套': {
                date: '2026-12-29',
                hotel: '媚力泊 房務',
                item: '被套',
                count: '12',
                doubleCount: '11',
                signature: signed,
                doubleSignature: signed,
                doubleSignDate: '2026-12-29 16:21:00',
                note: '',
                department: '房務',
            },
            '2026-12-30_媚力泊 房務_床單': {
                date: '2026-12-30',
                hotel: '媚力泊 房務',
                item: '床單',
                count: '3',
                doubleCount: '3',
                signature: '',
                doubleSignature: '',
                note: '這筆日期寫錯',
                department: '房務',
            },
            '2026-12-31_媚力泊 房務_枕套': {
                date: '2026-12-31',
                hotel: '媚力泊 房務',
                item: '枕套',
                count: '0',
                doubleCount: '7',
                signature: signed,
                doubleSignature: '',
                note: '',
                department: '房務',
            },
        },
        deletes: {},
        logistics: {
            '2026-12-29_媚力泊_房務': {
                date: '2026-12-29',
                hotelKeyword: '媚力泊',
                deptName: '房務',
                clientSig: '',
                driverSig: '',
                items: [
                    { itemName: '床單', originalQty: '18', actualQty: '18' },
                    { itemName: '被套', originalQty: '11', actualQty: '11' },
                ],
            },
            '2026-12-30_媚力泊_房務': {
                date: '2026-12-30',
                hotelKeyword: '媚力泊',
                deptName: '房務',
                clientSig: '',
                driverSig: '',
                items: [
                    { itemName: '床單', originalQty: '3', actualQty: '3' },
                ],
            },
        },
    };
}
