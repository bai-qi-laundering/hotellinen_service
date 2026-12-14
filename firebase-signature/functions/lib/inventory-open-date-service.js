// 簽收觸發與每日自動結單：更新 inventory_batch_states/{批次} 與 inventory_config/open_dates 摘要。
// 現場盤點頁只監聽摘要那一份文件，不再讀簽收單。
import './flower-branch.js';
import './inventory-open-date.js';

const O = globalThis.InventoryOpenDate;
const SCHEDULE_TTL = 5 * 60 * 1000;
let scheduleCache = { at: 0, value: null, items: [] };

export async function loadSchedules(db, now = Date.now()) {
    if (scheduleCache.value && now - scheduleCache.at < SCHEDULE_TTL) return scheduleCache.value;
    const snap = await db.collection('inventory_config').doc('master_template').get();
    const data = snap.exists ? snap.data() : {};
    const value = Array.isArray(data.deliverySchedules) ? data.deliverySchedules : [];
    const items = Array.isArray(data.items) ? data.items : [];
    scheduleCache = { at: now, value, items };
    return value;
}
export function resetScheduleCache() { scheduleCache = { at: 0, value: null, items: [] }; }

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
    const nextOpen = O.advanceTarget(receipt.date, batch, schedules, O.taipeiToday(now));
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
    const stillSigned = sameDay.docs.some(doc => doc.id !== receipt.id && O.signedFor(doc.data(), batch) &&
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
    // 先不讀資料就判斷：任何一方或只看司機的規則下都沒有簽名變化，就結束。
    if (!O.signatureChange(before, after) && !O.signatureChange(before, after, { key: O.DRIVER_SIGN_ONLY[0] }))
        return { changed: false, reason: 'no-signature-change' };
    const current = after || before;
    if (!O.day(current?.date)) return { changed: false, reason: 'no-date' };
    const schedules = await loadSchedules(db, now);
    const batch = batchOfReceipt(current, schedules);
    if (!batch) return { changed: false, reason: 'exempt' };
    // 依這個批次的規則判斷（H2O 只看司機簽名）。
    const change = O.signatureChange(before, after, batch);
    if (!change) return { changed: false, reason: 'no-signature-change' };
    const receipt = { ...change.receipt, id };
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

// 開放日比今天早超過一天時，改開今天或之後的下一個收送日。舊日期的盤點與物流單留在原地。
async function advanceExpiredBatch({ db, batch, fromDate, schedules, now, today, logger }) {
    let nextOpen;
    try {
        nextOpen = O.nextDeliveryOnOrAfter(today, batch, schedules);
    } catch (error) {
        logger.error('inventory_auto_close_expired_failed', { batch: batch.id, error: error.message });
        return { error: error.message };
    }
    if (!(nextOpen > fromDate)) return { skipped: 'next-not-after', from: fromDate, nextOpen };
    try {
        const advanced = await db.runTransaction(async tx => {
            const snap = await tx.get(stateRef(db, batch.id));
            const state = snap.exists ? snap.data() : {};
            const current = O.day(state.openDate) || fromDate;
            if (current && !O.openDateExpired(current, today)) return null;
            if (!(nextOpen > current)) return null;
            const patch = O.replaceOpenDatePatch(nextOpen, now, 'automatic-expired');
            await writeState(tx, db, batch, state, patch);
            return { batch: batch.id, from: current, openDate: nextOpen };
        });
        if (advanced) logger.info('inventory_auto_close_expired', advanced);
        return advanced ? { advanced } : { skipped: 'already-current' };
    } catch (error) {
        logger.error('inventory_auto_close_expired_failed', { batch: batch.id, error: error.message });
        return { error: error.message };
    }
}

async function advanceExpiredOpenDates({ db, batches, schedules, items, now, today, logger }) {
    const described = O.describeOpenDateBatches(items, schedules, batches);
    const realByNorm = new Map(described.map(row => [O.norm(row.batch.id), row]));
    const queued = new Map();
    const skipped = [], failures = [], expiredAdvanced = [];
    const logged = new Set();
    const skip = (batch, reason, extra = {}) => {
        const key = `${batch}|${reason}`;
        if (logged.has(key)) return;
        logged.add(key);
        skipped.push({ batch, reason, ...extra });
        logger.info('inventory_auto_close_expired_skip', { batch, reason, ...extra });
    };
    for (const [id, entry] of Object.entries(batches)) {
        if (!O.openDateExpired(entry?.openDate, today)) continue;
        const real = realByNorm.get(O.norm(id));
        if (!real) {
            skip(id, 'no-inventory-department');
            continue;
        }
        if (!O.openDateExpired(real.entry?.openDate, today)) {
            if (id !== real.batch.id) skip(id, 'duplicate-width-key', { canonical: real.batch.id });
            continue;
        }
        const prev = queued.get(O.norm(real.batch.id));
        if (!prev || id === real.batch.id) queued.set(O.norm(real.batch.id), real);
    }
    for (const row of queued.values()) {
        const outcome = await advanceExpiredBatch({
            db, batch: row.batch, fromDate: O.day(row.entry.openDate), schedules, now, today, logger,
        });
        if (outcome.error) failures.push({ batch: row.batch.id, error: outcome.error });
        else if (outcome.skipped) skip(row.batch.id, outcome.skipped, { from: outcome.from, nextOpen: outcome.nextOpen });
        else if (outcome.advanced) expiredAdvanced.push(outcome.advanced);
    }
    return { expiredAdvanced, skipped, failures };
}

// 這批的盤點紀錄是否沒有任何數量。每個盤點部門一次查詢（hotel in 每 30 個一組），讀取量 = 該日該批的紀錄數。
async function batchSheetQuantity(db, hotels, date) {
    const names = [...new Set((hotels || []).map(name => String(name || '').trim()).filter(Boolean))];
    if (!names.length) return { known: false, empty: false, reads: 0 };
    const records = [];
    for (let i = 0; i < names.length; i += 30) {
        const snap = await db.collection('inventory_records').where('date', '==', date).where('hotel', 'in', names.slice(i, i + 30)).get();
        for (const doc of snap.docs) records.push(doc.data());
    }
    return { known: true, empty: O.sheetIsEmpty(records), reads: records.length };
}

class OpenDateRequestError extends Error {
    constructor(message, reason) { super(message); this.userFacing = true; this.reason = reason; }
}

// 在 state／summary 寫入「無收回」並開下一個收送日。開放日在交易裡再核對一次，已被別人改掉就不寫。
async function applyNoPickup({ db, batch, fromDate, schedules, now, today, reason }) {
    const nextOpen = O.advanceTarget(fromDate, batch, schedules, today);
    return db.runTransaction(async tx => {
        const snap = await tx.get(stateRef(db, batch.id));
        const state = snap.exists ? snap.data() : {};
        const current = O.day(state.openDate) || fromDate;
        if (current !== fromDate) return null;
        const patch = O.noPickupPatch(state, fromDate, nextOpen, now, reason);
        await writeState(tx, db, batch, state, patch);
        return { batch: batch.id, from: fromDate, openDate: nextOpen, noPickupDate: fromDate, reason };
    });
}

// 現場按「本日無收回」：開放日必須就是這一天，這天不能已有任何數量。不需要簽名。
export async function markNoPickup({ db, batchId, date, now = Date.now(), logger = console }) {
    const id = String(batchId || '').trim();
    const want = O.day(date);
    if (!id || !want) throw new OpenDateRequestError('缺少批次或日期', 'bad-request');
    const today = O.taipeiToday(now);
    const schedules = await loadSchedules(db, now);
    const summary = await summaryRef(db).get();
    const batches = summary.exists ? summary.data().batches || {} : {};
    const described = O.describeOpenDateBatches(scheduleCache.items || [], schedules, batches);
    const row = described.find(entry => O.norm(entry.batch.id) === O.norm(id));
    if (!row) throw new OpenDateRequestError('這個批次沒有盤點部門，不能標示無收回', 'no-inventory-department');
    const current = O.day(row.entry?.openDate);
    if (current !== want) throw new OpenDateRequestError(
        current ? '目前開放的日期是 ' + current + '，請重新整理後再按' : '這一批尚未設定開放日期', 'open-date-changed');
    const sheet = await batchSheetQuantity(db, row.hotels, want);
    if (!sheet.known) throw new OpenDateRequestError('找不到這一批的盤點品項，請聯絡老闆', 'no-hotels');
    if (!sheet.empty) throw new OpenDateRequestError(want + ' 已經填了數量，不能標示無收回。數量要改成 0 請直接修改品項。', 'has-quantity');
    const result = await applyNoPickup({ db, batch: row.batch, fromDate: want, schedules, now, today, reason: 'no-pickup' });
    if (!result) throw new OpenDateRequestError('開放日期剛剛被改動，請重新整理後再按', 'open-date-changed');
    logger.info('inventory_no_pickup', result);
    return { changed: true, ...result };
}

// 昨天的單到中午仍沒有任何數量：改開下一個收送日（不用等超過一天）。有數量的單不動。
async function advanceEmptyBatch({ db, batch, hotels, fromDate, schedules, now, today, logger }) {
    try {
        const sheet = await batchSheetQuantity(db, hotels, fromDate);
        if (!sheet.known) return { skipped: 'no-hotels' };
        if (!sheet.empty) return { skipped: 'has-quantity' };
        const advanced = await applyNoPickup({ db, batch, fromDate, schedules, now, today, reason: 'automatic-empty' });
        if (advanced) logger.info('inventory_auto_close_empty', advanced);
        return advanced ? { advanced } : { skipped: 'already-current' };
    } catch (error) {
        logger.error('inventory_auto_close_empty_failed', { batch: batch.id, error: error.message });
        return { error: error.message };
    }
}

async function advanceEmptyOpenDates({ db, batches, schedules, items, now, today, logger, done }) {
    const described = O.describeOpenDateBatches(items, schedules, batches);
    const emptyAdvanced = [], skipped = [], failures = [];
    for (const row of described) {
        if (done.has(O.norm(row.batch.id))) continue;
        if (!O.emptySheetDue(row.entry?.openDate, row.batch.key, now)) continue;
        const outcome = await advanceEmptyBatch({
            db, batch: row.batch, hotels: row.hotels, fromDate: O.day(row.entry.openDate), schedules, now, today, logger,
        });
        if (outcome.error) failures.push({ batch: row.batch.id, error: outcome.error });
        else if (outcome.skipped) skipped.push({ batch: row.batch.id, reason: outcome.skipped });
        else if (outcome.advanced) emptyAdvanced.push(outcome.advanced);
    }
    return { emptyAdvanced, skipped, failures };
}

// 現場頁只在看到過期日期時呼叫一次。沒過期、或沒有盤點部門的舊鍵，不寫資料。
export async function catchUpExpiredOpenDate({ db, batchId, now = Date.now(), logger = console }) {
    const id = String(batchId || '').trim();
    if (!id) return { changed: false, reason: 'no-batch' };
    const today = O.taipeiToday(now);
    const schedules = await loadSchedules(db, now);
    const summary = await summaryRef(db).get();
    const batches = summary.exists ? summary.data().batches || {} : {};
    const described = O.describeOpenDateBatches(scheduleCache.items || [], schedules, batches);
    const row = described.find(entry => O.norm(entry.batch.id) === O.norm(id));
    if (!row) return { changed: false, reason: 'no-inventory-department' };
    const from = O.day(row.entry?.openDate);
    if (!O.openDateExpired(from, today)) {
        if (!O.emptySheetDue(from, row.batch.key, now)) return { changed: false, reason: 'not-expired' };
        const empty = await advanceEmptyBatch({ db, batch: row.batch, hotels: row.hotels, fromDate: from, schedules, now, today, logger });
        if (empty.error) throw new Error(empty.error);
        if (!empty.advanced) return { changed: false, reason: empty.skipped || 'unchanged' };
        return { changed: true, ...empty.advanced };
    }
    const outcome = await advanceExpiredBatch({ db, batch: row.batch, fromDate: from, schedules, now, today, logger });
    if (outcome.error) throw new Error(outcome.error);
    if (!outcome.advanced) return { changed: false, reason: outcome.skipped || 'unchanged' };
    return { changed: true, ...outcome.advanced };
}

// 每天中午後：開放日比今天早超過一天就改開今天或之後的收送日，數量留在原日期；
// 開放日是昨天而整張單沒有任何數量（空白或全 0）時，也直接改開下一個收送日。
// 另外，開放日還沒過期、但物流單有實際數量且已滿兩天沒人簽時，仍照簽收開下一批。
export async function runAutoClose({ db, now = Date.now(), logger = console }) {
    const summary = await summaryRef(db).get();
    const batches = summary.exists ? summary.data().batches || {} : {};
    const today = O.taipeiToday(now);
    const due = Object.entries(batches).filter(([, entry]) => O.autoCloseDue(entry?.openDate, now));
    const expired = Object.entries(batches).filter(([, entry]) => O.openDateExpired(entry?.openDate, today));
    const emptyDue = Object.entries(batches).filter(([id, entry]) => O.emptySheetDue(entry?.openDate, entry?.key || id, now));
    if (!due.length && !expired.length && !emptyDue.length) return { closed: [], failures: [], expiredAdvanced: [], emptyAdvanced: [], skipped: [] };
    const schedules = await loadSchedules(db, now);
    const items = scheduleCache.items || [];
    const caughtUp = await advanceExpiredOpenDates({ db, batches, schedules, items, now, today, logger });
    const caught = new Set(caughtUp.expiredAdvanced.map(row => O.norm(row.batch)));
    // 開放日是昨天、現在已過中午、整張單沒有數量：直接開下一個收送日。
    let emptied = { emptyAdvanced: [], skipped: [], failures: [] };
    if (emptyDue.length) {
        emptied = await advanceEmptyOpenDates({ db, batches, schedules, items, now, today, logger, done: caught });
        for (const row of emptied.emptyAdvanced) caught.add(O.norm(row.batch));
    }
    const pendingDue = due.filter(([id]) => !caught.has(O.norm(id)));
    const closed = [], failures = [...caughtUp.failures, ...emptied.failures];
    if (pendingDue.length) {
        const byDate = new Map();
        for (const [id, entry] of pendingDue) {
            if (!byDate.has(entry.openDate)) byDate.set(entry.openDate, []);
            byDate.get(entry.openDate).push({ id, entry });
        }
        for (const [date, rows] of byDate) {
            const receipts = await db.collection('logistics_records').where('date', '==', date).get();
            for (const { id } of rows) {
                const found = receipts.docs.find(doc => O.closable(doc.data(), date) && O.receiptHasPositiveItem(doc.data())
                    && O.norm(batchOfReceipt(doc.data(), schedules)?.id) === O.norm(id));
                if (!found) continue;
                const batch = batchOfReceipt(found.data(), schedules);
                try {
                    const receipt = { ...found.data(), id: found.id };
                    const reason = O.signedFor(found.data(), batch) ? 'signature' : 'automatic';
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
    }
    return { closed, failures, expiredAdvanced: caughtUp.expiredAdvanced, emptyAdvanced: emptied.emptyAdvanced, skipped: [...caughtUp.skipped, ...emptied.skipped] };
}
