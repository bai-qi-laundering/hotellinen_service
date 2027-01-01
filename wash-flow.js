// 折疊頁卡片：待折疊依洗滌時間由舊到新；已完成可另開來看。

import {
    WASH_REWORK_REASONS, WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING, WASH_STATUS_VOIDED,
    recordReadyForShip, washFoldStatus, washItemFoldedQty, washItemOpenQty, washItemQty, washItemRewashQty,
    washOperatorProgress, washRecordShipped,
} from './wash-config.js';
import { formatMd } from './special-time.js';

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
        .filter(record => isActiveWashRecord(record) && !washRecordShipped(record) && (record.status === WASH_STATUS_PENDING || record.status === WASH_STATUS_PARTIAL || !record.status))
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
        .filter(record => isActiveWashRecord(record) && washRecordShipped(record))
        .filter(record => {
            if (!needle) return true;
            const hay = `${record.baseName || ''} ${record.department || ''} ${record.hotel || ''}`
                .normalize('NFKC').replace(/\s+/g, '').toLowerCase();
            return hay.includes(needle);
        })
        .slice()
        .sort((a, b) => String(foldCompletedAt(b)).localeCompare(String(foldCompletedAt(a))) || String(b.id || '').localeCompare(String(a.id || '')));
}

export function foldRowKey(record, line, kind = 'open') {
    return `${record?.id || ''}\t${String(line?.item || '').trim()}\t${kind}`;
}

export function washReworkNote(line) {
    const count = Number(line?.reworkCount || 0);
    if (!count && !line?.rewashDate) return '';
    const bits = [`重工 ${count || 1} 次`];
    if (line?.rewashDate) bits.push(`退回 ${formatMd(line.rewashDate)}`);
    const reason = [line?.rewashReason, line?.rewashNote].filter(Boolean).join(' ');
    if (reason) bits.push(reason);
    return bits.join('・');
}

function boardRow(record, line, kind, qty) {
    return {
        key: foldRowKey(record, line, kind),
        washId: record.id,
        item: String(line.item || '').trim(),
        qty,
        kind,
        washDate: washRecordDate(record),
        washSignedAt: record.washSignedAt || '',
        baseName: record.baseName || '',
        department: record.department || '',
        hotel: record.hotel || '',
        sectionKey: foldGroupKey(record),
        note: washReworkNote(line),
        operatorSignature: line.operatorSignature || '',
        operatorSignedAt: line.operatorSignedAt || '',
        record,
        line,
    };
}

export function foldBoardRows(records, { folded = false } = {}) {
    const rows = [];
    for (const record of records || []) {
        for (const line of record.items || []) {
            if (folded) {
                if (washRecordShipped(record)) rows.push(boardRow(record, line, 'shipped', washItemQty(line)));
                continue;
            }
            const open = washItemOpenQty(record, line);
            const done = washItemFoldedQty(record, line);
            const rewash = washItemRewashQty(line);
            if (open > 0) rows.push(boardRow(record, line, 'open', open));
            if (done > 0) rows.push(boardRow(record, line, 'folded', done));
            if (rewash > 0) rows.push(boardRow(record, line, 'rewash', rewash));
        }
    }
    return rows;
}

export function groupShipProgress(records) {
    let total = 0;
    let folded = 0;
    let rewash = 0;
    for (const record of records || []) {
        const progress = washOperatorProgress(record);
        total += progress.total;
        folded += progress.folded;
        rewash += progress.rewash;
    }
    return {
        total,
        folded,
        rewash,
        ready: total > 0 && folded === total && rewash === 0 && (records || []).every(recordReadyForShip),
        label: `已折 ${folded}/${total}${rewash ? `，重洗 ${rewash}` : ''}`,
    };
}

export function foldBoardColumns(records, query = '', today = '', { folded = false } = {}) {
    const source = folded ? foldedHistoryCards(records, query) : pendingFoldCards(records, query);
    const rows = foldBoardRows(source, { folded });
    const columns = [];
    const byDate = new Map();
    for (const row of rows) {
        let column = byDate.get(row.washDate);
        if (!column) {
            column = { washDate: row.washDate, overdue: isWashOverdue({ washDate: row.washDate }, today), sections: [] };
            byDate.set(row.washDate, column);
            columns.push(column);
        }
        let section = column.sections.find(item => item.key === row.sectionKey);
        if (!section) {
            section = { key: row.sectionKey, baseName: row.baseName, department: row.department, hotel: row.hotel, rows: [], records: [] };
            column.sections.push(section);
        }
        section.rows.push(row);
        if (!section.records.some(record => record.id === row.record.id)) section.records.push(row.record);
    }
    const direction = folded ? -1 : 1;
    columns.sort((a, b) => direction * a.washDate.localeCompare(b.washDate));
    for (const column of columns) {
        column.sections.sort((a, b) => a.baseName.localeCompare(b.baseName, 'zh-Hant') || a.department.localeCompare(b.department, 'zh-Hant'));
        for (const section of column.sections) {
            section.rows.sort((a, b) => String(a.washSignedAt).localeCompare(String(b.washSignedAt)) || a.item.localeCompare(b.item, 'zh-Hant') || a.kind.localeCompare(b.kind));
            section.progress = groupShipProgress(section.records);
        }
    }
    return columns;
}

function findItem(record, item) {
    const name = String(item || '').trim();
    const line = (record?.items || []).find(row => String(row.item || '').trim() === name);
    if (!line) throw new Error('找不到這個品項');
    return line;
}

function replaceItem(record, item, nextLine) {
    return {
        ...record,
        items: (record.items || []).map(line => String(line.item || '').trim() === item ? nextLine : line),
    };
}

export function applyOperatorFold(record, { items, signature, signedAt } = {}) {
    if (!record) throw new Error('找不到這張洗滌單');
    if (washRecordShipped(record)) throw new Error('這張單已出貨');
    if (record.status === WASH_STATUS_VOIDED || record.deleted) throw new Error('這張單已作廢');
    if (!signature) throw new Error('請作業人先簽名');
    if (!signedAt) throw new Error('缺少作業人簽名時間');
    const names = [...new Set((items || []).map(item => String(item || '').trim()).filter(Boolean))];
    if (!names.length) throw new Error('請先勾選要折疊的品項');
    let next = { ...record, items: (record.items || []).map(line => ({ ...line })) };
    for (const name of names) {
        const line = findItem(next, name);
        const open = washItemOpenQty(next, line);
        if (open <= 0) throw new Error(`${name} 沒有可折的數量`);
        next = replaceItem(next, name, {
            ...line,
            foldedQty: washItemFoldedQty(next, line) + open,
            operatorSignature: signature,
            operatorSignedAt: signedAt,
        });
    }
    next.status = washFoldStatus(next);
    next.foldOperatorSignature = signature;
    next.foldOperatorSignedAt = signedAt;
    return next;
}

export function returnWashItem(record, { item, qty, reason, note, at } = {}) {
    if (!record) throw new Error('找不到這張洗滌單');
    if (washRecordShipped(record)) throw new Error('已出貨，無法退回洗滌');
    if (record.status === WASH_STATUS_VOIDED || record.deleted) throw new Error('這張單已作廢');
    if (!at) throw new Error('缺少時間');
    const name = String(item || '').trim();
    const line = findItem(record, name);
    const available = washItemOpenQty(record, line) + washItemFoldedQty(record, line);
    const count = Number(qty);
    if (!Number.isInteger(count) || count < 1 || count > available) throw new Error('退回數量不正確');
    const why = String(reason || '').trim();
    if (!WASH_REWORK_REASONS.includes(why)) throw new Error('請選擇退回原因');
    const extra = String(note || '').trim();
    if (why === '其他' && !extra) throw new Error('請填寫其他原因');
    let open = washItemOpenQty(record, line);
    let folded = washItemFoldedQty(record, line);
    let left = count;
    const fromOpen = Math.min(open, left);
    open -= fromOpen;
    left -= fromOpen;
    folded -= left;
    const round = Number(line.reworkCount || 0) + 1;
    const date = String(at).slice(0, 10);
    const history = Array.isArray(line.reworkHistory) ? line.reworkHistory.slice() : [];
    history.push({ at, date, qty: count, reason: why, note: extra, round });
    const nextLine = {
        ...line,
        foldedQty: folded,
        rewashQty: washItemRewashQty(line) + count,
        reworkCount: round,
        rewashReason: why,
        rewashNote: extra,
        rewashAt: at,
        rewashDate: date,
        reworkHistory: history,
    };
    if (folded <= 0) {
        nextLine.operatorSignature = '';
        nextLine.operatorSignedAt = '';
    }
    const next = replaceItem(record, name, nextLine);
    next.status = washFoldStatus(next);
    return next;
}

export function completeWashRewash(record, { item, at } = {}) {
    if (!record) throw new Error('找不到這張洗滌單');
    if (washRecordShipped(record)) throw new Error('這張單已出貨');
    const name = String(item || '').trim();
    const line = findItem(record, name);
    if (washItemRewashQty(line) <= 0) throw new Error('這個品項沒有重洗中的數量');
    if (!at) throw new Error('缺少時間');
    const history = Array.isArray(line.reworkHistory) ? line.reworkHistory.slice() : [];
    history.push({ at, date: String(at).slice(0, 10), qty: washItemRewashQty(line), reason: line.rewashReason || '', note: line.rewashNote || '', round: line.reworkCount || 1, type: 'rewash-done' });
    const next = replaceItem(record, name, { ...line, rewashQty: 0, rewashDoneAt: at, reworkHistory: history });
    next.status = washFoldStatus(next);
    return next;
}

export function resetOperatorTicks(record) {
    if (!record) throw new Error('找不到這張洗滌單');
    if (washRecordShipped(record)) throw new Error('已出貨，請先退回出貨');
    const items = (record.items || []).map(line => ({
        ...line,
        foldedQty: 0,
        operatorSignature: '',
        operatorSignedAt: '',
    }));
    const next = { ...record, items, foldOperatorSignature: '', foldOperatorSignedAt: '', status: '' };
    next.status = washFoldStatus(next);
    return next;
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
