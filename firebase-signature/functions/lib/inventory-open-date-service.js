// 簽收觸發與每日自動結單：更新 inventory_batch_states/{批次} 與 inventory_config/open_dates 摘要。
// 現場盤點頁只監聽摘要那一份文件，不再讀簽收單。
import './flower-branch.js';
import './inventory-open-date.js';

const O = globalThis.InventoryOpenDate;
const SCHEDULE_TTL = 5 * 60 * 1000;
let scheduleCache = { at: 0, value: null };

export async function loadSchedules(db, now = Date.now()) {
    if (scheduleCache.value && now - scheduleCache.at < SCHEDULE_TTL) return scheduleCache.value;
    const snap = await db.collection('inventory_config').doc('master_template').get();
    const value = (snap.exists && Array.isArray(snap.data().deliverySchedules)) ? snap.data().deliverySchedules : [];
    scheduleCache = { at: now, value };
    return value;
}
export function resetScheduleCache() { scheduleCache = { at: 0, value: null }; }

const stateRef = (db, id) => db.collection(O.STATE_COLLECTION).doc(id);
const summaryRef = db => db.collection(O.SUMMARY_PATH[0]).doc(O.SUMMARY_PATH[1]);

function batchOfReceipt(receipt, schedules) {
    const { base, department } = O.receiptBase(receipt.hotelKeyword, receipt.deptName);
    return O.batchFor(base, department, schedules);
}

async function writeState(tx, db, batch, state, patch) {
    tx.set(stateRef(db, batch.id), { ...patch, hotel: batch.key, department: batch.department }, { merge: true });
    tx.set(summaryRef(db), { batches: { [batch.id]: O.summaryEntry({ ...state, ...patch }, batch) } }, { merge: true });
}

export async function advanceBatch({ db, batch, receipt, schedules, now, reason }) {
    const nextOpen = O.nextOpenDate(receipt.date, batch, schedules);
    return db.runTransaction(async tx => {
        const snap = await tx.get(stateRef(db, batch.id));
        const state = snap.exists ? snap.data() : {};
        const patch = O.advancePatch(state, receipt, nextOpen, now, reason);
        if (!patch) return { changed: false, batch: batch.id };
        await writeState(tx, db, batch, state, patch);
        return { changed: true, batch: batch.id, openDate: patch.openDate };
    });
}

async function revertBatch({ db, batch, receipt, schedules, now, sourceId = batch.id }) {
    // 同一批同一天還有其他有效簽名（另一部門或另一方），批次不退回。
    const sameDay = await db.collection('logistics_records').where('date', '==', O.day(receipt.date)).get();
    const stillSigned = sameDay.docs.some(doc => doc.id !== receipt.id && O.signed(doc.data()) &&
        batchOfReceipt(doc.data(), schedules)?.id === sourceId);
    if (stillSigned) return { changed: false, batch: batch.id, reason: 'same-day-signature' };
    return db.runTransaction(async tx => {
        const snap = await tx.get(stateRef(db, batch.id));
        if (!snap.exists) return { changed: false, batch: batch.id };
        const state = snap.data();
        const result = O.revertPatch(state, receipt, now);
        if (!result) return { changed: false, batch: batch.id };
        if (result.review) {
            await writeState(tx, db, batch, state, { needsReview: result.review, updatedAt: now });
            return { changed: false, batch: batch.id, review: result.review };
        }
        await writeState(tx, db, batch, state, result);
        return { changed: true, batch: batch.id, openDate: result.openDate };
    });
}

// 物流單寫入。沒有簽名變化的寫入（改數量、備註）直接結束，Firestore 讀取 0 次。
export async function handleReceiptWrite({ db, id, before, after, now = Date.now() }) {
    const change = O.signatureChange(before, after);
    if (!change) return { changed: false, reason: 'no-signature-change' };
    const receipt = { ...change.receipt, id };
    if (!O.day(receipt.date)) return { changed: false, reason: 'no-date' };
    const schedules = await loadSchedules(db, now);
    const batch = batchOfReceipt(receipt, schedules);
    if (!batch) return { changed: false, reason: 'exempt' };
    const linked = O.linkedBatches(batch, schedules);
    if (change.type === 'signed') {
        const result = await advanceBatch({ db, batch, receipt, schedules, now, reason: 'signature' });
        if (linked.length) result.linked = await Promise.all(linked.map(other =>
            advanceBatch({ db, batch: other, receipt, schedules, now, reason: 'signature' })));
        return result;
    }
    const result = await revertBatch({ db, batch, receipt, schedules, now });
    if (linked.length) result.linked = await Promise.all(linked.map(other =>
        revertBatch({ db, batch: other, receipt, schedules, now, sourceId: batch.id })));
    return result;
}

// 每天中午後：開放日期已滿兩天、物流單有品項卻沒人簽，視為結單並開下一批。
export async function runAutoClose({ db, now = Date.now(), logger = console }) {
    const summary = await summaryRef(db).get();
    const batches = summary.exists ? summary.data().batches || {} : {};
    const due = Object.entries(batches).filter(([, entry]) => O.autoCloseDue(entry.openDate, now));
    if (!due.length) return { closed: [] };
    const schedules = await loadSchedules(db, now);
    const byDate = new Map();
    for (const [id, entry] of due) {
        if (!byDate.has(entry.openDate)) byDate.set(entry.openDate, []);
        byDate.get(entry.openDate).push({ id, entry });
    }
    const closed = [], failures = [];
    for (const [date, rows] of byDate) {
        const receipts = await db.collection('logistics_records').where('date', '==', date).get();
        for (const { id } of rows) {
            const found = receipts.docs.find(doc => O.closable(doc.data(), date) && batchOfReceipt(doc.data(), schedules)?.id === id);
            if (!found) continue;
            const batch = batchOfReceipt(found.data(), schedules);
            try {
                const receipt = { ...found.data(), id: found.id }, reason = O.signed(found.data()) ? 'signature' : 'automatic';
                const result = await advanceBatch({ db, batch, receipt, schedules, now, reason });
                if (result.changed) closed.push(result);
                for (const other of O.linkedBatches(batch, schedules)) {
                    const linked = await advanceBatch({ db, batch: other, receipt, schedules, now, reason });
                    if (linked.changed) closed.push(linked);
                }
            } catch (error) {
                failures.push({ batch: id, error: error.message });
                logger.error('inventory_auto_close_failed', { batch: id, error: error.message });
            }
        }
    }
    return { closed, failures };
}
