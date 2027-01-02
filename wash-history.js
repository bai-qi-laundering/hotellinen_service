// 洗滌登記的歷史只供查看。過去的單不能從這裡改、刪或重簽。

import { WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING, WASH_STATUS_VOIDED } from './wash-config.js';
import { washRecordDate } from './wash-flow.js';

export function shiftWashDate(date, days) {
    const stamp = Date.parse(`${date}T00:00:00+08:00`);
    if (!Number.isFinite(stamp)) throw new Error('日期不正確');
    const next = new Date(stamp + days * 86400000);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(next);
    return parts;
}

export function defaultWashHistoryRange(today) {
    return { start: shiftWashDate(today, -13), end: today };
}

export function washHistoryStatus(record) {
    if (record?.deleted || record?.status === WASH_STATUS_VOIDED) return WASH_STATUS_VOIDED;
    if (record?.status === WASH_STATUS_FOLDED) return WASH_STATUS_FOLDED;
    if (record?.status === WASH_STATUS_PARTIAL) return WASH_STATUS_PARTIAL;
    return WASH_STATUS_PENDING;
}

export function filterWashHistory(records, { start = '', end = '', hotel = '', department = '' } = {}) {
    const hotelNeedle = String(hotel || '').trim();
    const deptNeedle = String(department || '').trim();
    return (records || [])
        .filter(record => record && record.id)
        .filter(record => {
            const date = washRecordDate(record);
            if (start && date && date < start) return false;
            if (end && date && date > end) return false;
            if (hotelNeedle && record.baseName !== hotelNeedle) return false;
            if (deptNeedle && record.department !== deptNeedle) return false;
            return true;
        })
        .slice()
        .sort((a, b) => washRecordDate(b).localeCompare(washRecordDate(a))
            || String(b.washSignedAt || '').localeCompare(String(a.washSignedAt || ''))
            || String(b.id || '').localeCompare(String(a.id || '')));
}

export function washHistoryItemsText(record) {
    return (record?.items || []).map(line => `${line.item}×${line.qty}`).join('、') || '無品項';
}
