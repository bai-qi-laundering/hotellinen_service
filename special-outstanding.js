// 特處「未回」：飯店送洗後，還沒由辦公室送出（已送出）的特處品項。
// 送洗對點單的填寫紀錄對帳用；依飯店送洗日（receivedDate）和品項加總，重工拆出的件數一起算。
import { SENT_STATUS } from './special-status.js';

export const STAGE_LABELS = Object.freeze({
    待洗滌: '洗滌',
    待撐開: '撐開',
    待摺疊: '摺疊',
    重工中: '重工',
    已簽名: '辦公室',
    數量不符: '數量不符',
});

const itemKey = item => '特處' + String(item || '').normalize('NFKC').trim().replace(/^(特處)+/, '');

export function summarizeOutstanding(docs) {
    const byDate = new Map();
    let total = 0;
    for (const doc of docs || []) {
        if (!doc || doc.deleted || doc.status === SENT_STATUS) continue;
        const qty = Number(doc.qty);
        if (!Number.isFinite(qty) || qty <= 0) continue;
        const date = String(doc.receivedDate || '');
        const item = itemKey(doc.item);
        const stage = STAGE_LABELS[doc.status] || doc.status || '處理中';
        if (!byDate.has(date)) byDate.set(date, new Map());
        const items = byDate.get(date);
        if (!items.has(item)) items.set(item, { item, qty: 0, stages: {} });
        const row = items.get(item);
        row.qty += qty;
        row.stages[stage] = (row.stages[stage] || 0) + qty;
        total += qty;
    }
    const items = [...new Set([...byDate.values()].flatMap(map => [...map.keys()]))];
    return { byDate, items, total };
}

export function stageText(stages) {
    return Object.entries(stages || {}).map(([stage, qty]) => `${stage} ${qty}`).join('、');
}
