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

function templateRowForHotel(items, hotel) {
    const list = Array.isArray(items) ? items : [];
    const exact = list.find(row => row && row.hotel === hotel);
    if (exact) return exact;
    const folded = list.filter(row => row && O.norm(row.hotel) === O.norm(hotel));
    return folded.length === 1 ? folded[0] : null;
}
// 與老闆頁 resolveLogisticsHotelParts 相同：先對範本全名，對不到再拆最後一段當部門。
function logisticsIdentity(items, hotel) {
    const row = templateRowForHotel(items, hotel);
    if (row) {
        return {
            hotelKeyword: String(row.baseName || hotel).trim(),
            deptName: String(row.deptName || '房務').trim(),
        };
    }
    let hotelKeyword = String(hotel || '').trim();
    let deptName = '房務';
    const parts = hotelKeyword.split(/\s+/).filter(Boolean);
    if (parts.length > 1) {
        deptName = parts.pop().trim();
        hotelKeyword = parts.join(' ').trim();
    }
    return { hotelKeyword, deptName };
}
function copiedDriverFields(source = {}) {
    const trim = value => String(value ?? '').trim();
    const named = trim(source.assignedDriver);
    const kind = trim(source.driverSource) || (named ? 'manual' : '');
    if (kind === 'schedule') {
        return {
            assignedDriver: named,
            driverSource: 'schedule',
            driverRoute: trim(source.driverRoute),
            driverEffectiveDate: trim(source.driverEffectiveDate),
        };
    }
    if (kind === 'manual') return { assignedDriver: named, driverSource: 'manual', driverRoute: '', driverEffectiveDate: '' };
    return { assignedDriver: '', driverSource: '', driverRoute: '', driverEffectiveDate: '' };
}
function sameLine(item, name) {
    const key = value => String(value ?? '').replace(/[\s\u3000]+/g, '').trim();
    const target = key(name);
    if (!target || !item || typeof item !== 'object') return false;
    return [item.itemName, item.inventoryItemName, ...(item.itemNameAliases || [])].some(value => key(value) === target);
}
function inventoryRecordId(date, hotel, item) {
    return `${date}_${hotel}_${String(item || '').replace(/\//g, '-')}`;
}
async function emptyAdvanceBlocked(db, record, oldDate, newDate, items) {
    const { hotelKeyword, deptName } = logisticsIdentity(items, record.hotel);
    const [inv, oldLog, newLog] = await Promise.all([
        db.collection('inventory_records').doc(inventoryRecordId(newDate, record.hotel, record.item)).get(),
        db.collection('logistics_records').doc(`${oldDate}_${hotelKeyword}_${deptName}`).get(),
        db.collection('logistics_records').doc(`${newDate}_${hotelKeyword}_${deptName}`).get(),
    ]);
    if (inv.exists) {
        const dest = inv.data();
        if (O.norm(dest.hotel) !== O.norm(record.hotel) || O.norm(dest.item) !== O.norm(record.item) || O.inventoryHasQuantity(dest))
            return 'destination-inventory';
    }
    for (const snap of [oldLog, newLog]) {
        if (!snap.exists) continue;
        const data = snap.data();
        if (data.manualDeletedReceipt || O.signed(data)) return 'logistics-locked';
        if (O.receiptHasPositiveItem(data)) return 'logistics-items';
    }
    return '';
}
function taipeiStamp(now) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(now));
    const get = type => parts.find(part => part.type === type)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}
// 老闆頁 changeOpenDate 的搬移：盤點文件改日期，對應物流品項跟著走；沒有品項就補一筆 0。
async function moveZeroInventoryRecord({ db, record, oldDate, newDate, items, now }) {
    const newId = inventoryRecordId(newDate, record.hotel, record.item);
    const { hotelKeyword, deptName } = logisticsIdentity(items, record.hotel);
    const oldLogId = `${oldDate}_${hotelKeyword}_${deptName}`;
    const newLogId = `${newDate}_${hotelKeyword}_${deptName}`;
    await db.runTransaction(async tx => {
        const oldInvRef = db.collection('inventory_records').doc(record.id);
        const newInvRef = db.collection('inventory_records').doc(newId);
        const oldLogRef = db.collection('logistics_records').doc(oldLogId);
        const newLogRef = db.collection('logistics_records').doc(newLogId);
        const [oldInvSnap, newInvSnap, oldLogSnap, newLogSnap] = await Promise.all([
            tx.get(oldInvRef), tx.get(newInvRef), tx.get(oldLogRef), tx.get(newLogRef),
        ]);
        if (!oldInvSnap.exists) return;
        const inv = oldInvSnap.data();
        if (inv.item === '_MANUAL_BORDER_') return;
        if (O.inventoryHasQuantity(inv)) throw new Error(`${inv.hotel || ''} ${inv.item || ''} 已有數量，停止搬移`);
        if (newInvSnap.exists) {
            const dest = newInvSnap.data();
            if (O.norm(dest.hotel) !== O.norm(inv.hotel) || O.norm(dest.item) !== O.norm(inv.item) || O.inventoryHasQuantity(dest))
                throw new Error(`${inv.hotel || ''} ${inv.item || ''} 新日期已有不同的盤點資料`);
        }
        const oldLog = oldLogSnap.exists ? oldLogSnap.data() : null;
        const newLog = newLogSnap.exists ? newLogSnap.data() : null;
        if (oldLog?.manualDeletedReceipt || newLog?.manualDeletedReceipt || O.signed(oldLog) || O.signed(newLog))
            throw new Error(`${inv.hotel || ''} 的物流單已簽名或已刪除，停止推進`);
        if (O.receiptHasPositiveItem(oldLog) || O.receiptHasPositiveItem(newLog))
            throw new Error(`${inv.hotel || ''} 的物流單有數量，停止推進`);
        const qty = inv.doubleCount !== undefined && inv.doubleCount !== null && String(inv.doubleCount).trim() !== ''
            ? String(inv.doubleCount) : String(inv.count ?? '0');
        let oldItems = oldLog ? [...(oldLog.items || [])] : [];
        const oldIndex = oldItems.findIndex(item => sameLine(item, inv.item));
        let movedItem = null;
        if (oldIndex > -1) {
            movedItem = { ...oldItems[oldIndex] };
            oldItems.splice(oldIndex, 1);
        }
        if (!movedItem) {
            movedItem = {
                itemName: inv.item,
                originalQty: qty,
                actualQty: qty,
                auntNote: inv.note || '',
                driverNote: '開放日期自動推進同步',
            };
        } else {
            movedItem.originalQty = qty;
            if (movedItem.actualQty === undefined || movedItem.actualQty === null || movedItem.actualQty === '')
                movedItem.actualQty = qty;
            movedItem.driverNote = movedItem.driverNote || '開放日期自動推進同步';
        }
        let newItems = newLog ? [...(newLog.items || [])] : [];
        const newIndex = newItems.findIndex(item => sameLine(item, inv.item));
        if (newIndex > -1) newItems[newIndex] = { ...newItems[newIndex], ...movedItem };
        else newItems.push(movedItem);
        tx.set(newInvRef, { ...inv, date: newDate });
        if (newId !== record.id) tx.delete(oldInvRef);
        if (oldLogSnap.exists) {
            if (oldItems.length > 0) tx.set(oldLogRef, { items: oldItems }, { merge: true });
            else tx.delete(oldLogRef);
        }
        if (newLogSnap.exists) tx.set(newLogRef, { items: newItems, forcedSync: true, manualDeletedReceipt: false }, { merge: true });
        else tx.set(newLogRef, {
            date: newDate, hotelKeyword, deptName, clientSig: '', driverSig: '', timestamp: taipeiStamp(now),
            forcedSync: true, manualDeletedReceipt: false, ...copiedDriverFields(oldLog || {}), items: newItems,
        });
    });
    return newId;
}

// 每天中午後：開放日期已滿兩天、物流單有實際數量卻沒人簽，視為結單並開下一批。
// 另外，開放日已比今天早超過兩天、當天盤點和物流都沒有實際數量時，改開今天之後的下一個收送日，0 數量跟著搬。
export async function runAutoClose({ db, now = Date.now(), logger = console }) {
    const summary = await summaryRef(db).get();
    const batches = summary.exists ? summary.data().batches || {} : {};
    const today = O.taipeiToday(now);
    const due = Object.entries(batches).filter(([, entry]) => O.autoCloseDue(entry?.openDate, now));
    const stale = Object.entries(batches).filter(([, entry]) => O.openDateStale(entry?.openDate, today));
    if (!due.length && !stale.length) return { closed: [], failures: [], emptyAdvanced: [], skipped: [] };
    const schedules = await loadSchedules(db, now);
    const items = scheduleCache.items || [];
    const byDate = new Map();
    for (const [id, entry] of due) {
        if (!byDate.has(entry.openDate)) byDate.set(entry.openDate, []);
        byDate.get(entry.openDate).push({ id, entry });
    }
    const closed = [], failures = [];
    for (const [date, rows] of byDate) {
        const receipts = await db.collection('logistics_records').where('date', '==', date).get();
        for (const { id } of rows) {
            const found = receipts.docs.find(doc => O.closable(doc.data(), date) && O.receiptHasPositiveItem(doc.data())
                && O.norm(batchOfReceipt(doc.data(), schedules)?.id) === O.norm(id));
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
    const empty = await advanceStaleEmpty({ db, batches, schedules, items, now, today, logger, closed });
    return {
        closed,
        failures: [...failures, ...empty.failures],
        emptyAdvanced: empty.emptyAdvanced,
        skipped: empty.skipped,
    };
}

async function advanceStaleEmpty({ db, batches, schedules, items, now, today, logger, closed }) {
    const described = O.describeOpenDateBatches(items, schedules, batches);
    const realByNorm = new Map(described.filter(row => row.editable).map(row => [O.norm(row.batch.id), row]));
    const closedIds = new Set(closed.map(row => O.norm(row.batch)));
    const queued = new Map();
    const skipped = [], failures = [], emptyAdvanced = [];
    const logged = new Set();
    const skip = (batch, reason, extra = {}) => {
        const key = `${batch}|${reason}`;
        if (logged.has(key)) return;
        logged.add(key);
        skipped.push({ batch, reason, ...extra });
        logger.info('inventory_auto_close_empty_skip', { batch, reason, ...extra });
    };
    for (const [id, entry] of Object.entries(batches)) {
        if (!O.openDateStale(entry?.openDate, today)) continue;
        const real = realByNorm.get(O.norm(id));
        if (!real) {
            skip(id, 'no-inventory-department');
            continue;
        }
        if (!O.openDateStale(real.entry?.openDate, today)) {
            if (id !== real.batch.id) skip(id, 'duplicate-width-key', { canonical: real.batch.id });
            continue;
        }
        if (closedIds.has(O.norm(real.batch.id))) continue;
        const prev = queued.get(O.norm(real.batch.id));
        if (!prev || id === real.batch.id) queued.set(O.norm(real.batch.id), real);
    }
    const dates = [...new Set([...queued.values()].map(row => O.day(row.entry.openDate)))];
    const inventoryByDate = new Map();
    const receiptsByDate = new Map();
    for (const date of dates) {
        inventoryByDate.set(date, await db.collection('inventory_records').where('date', '==', date).get());
        receiptsByDate.set(date, await db.collection('logistics_records').where('date', '==', date).get());
    }
    for (const row of queued.values()) {
        const batch = row.batch;
        const date = O.day(row.entry.openDate);
        if (!row.hotels.length) {
            skip(batch.id, 'no-hotels');
            continue;
        }
        const hotelKeys = new Set(row.hotels.map(hotel => O.norm(hotel)));
        const records = inventoryByDate.get(date).docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(record => hotelKeys.has(O.norm(record.hotel)));
        if (records.some(record => O.inventoryHasQuantity(record))) {
            skip(batch.id, 'has-quantity', { date });
            continue;
        }
        const receipts = receiptsByDate.get(date).docs
            .map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(receipt => !receipt.manualDeletedReceipt && O.norm(batchOfReceipt(receipt, schedules)?.id) === O.norm(batch.id));
        if (receipts.some(receipt => O.receiptHasPositiveItem(receipt))) {
            skip(batch.id, 'has-logistics-items', { date });
            continue;
        }
        if (receipts.some(receipt => O.signed(receipt))) {
            skip(batch.id, 'signed-receipt', { date });
            continue;
        }
        let nextOpen;
        try {
            nextOpen = O.nextOpenAfterToday(today, batch, schedules);
        } catch (error) {
            failures.push({ batch: batch.id, error: error.message });
            logger.error('inventory_auto_close_empty_failed', { batch: batch.id, error: error.message });
            continue;
        }
        if (!(nextOpen > date)) {
            skip(batch.id, 'next-date-not-after-open', { date, nextOpen });
            continue;
        }
        const stateSnap = await stateRef(db, batch.id).get();
        const stateOpen = stateSnap.exists ? O.day(stateSnap.data().openDate) : '';
        if (stateOpen && stateOpen !== date) {
            skip(batch.id, 'state-date-differs', { date, stateOpen });
            continue;
        }
        const zeros = records.filter(record => record.item !== '_MANUAL_BORDER_');
        let blocked = '';
        for (const record of zeros) {
            blocked = await emptyAdvanceBlocked(db, record, date, nextOpen, items);
            if (blocked) {
                skip(batch.id, blocked, { date, item: record.item });
                break;
            }
        }
        if (blocked) continue;
        try {
            const moved = [];
            for (const record of zeros)
                moved.push(await moveZeroInventoryRecord({ db, record, oldDate: date, newDate: nextOpen, items, now }));
            await db.runTransaction(async tx => {
                const snap = await tx.get(stateRef(db, batch.id));
                const state = snap.exists ? snap.data() : {};
                const current = O.day(state.openDate);
                if (current && current !== date) throw new Error('開放日期已變更，停止推進');
                const patch = O.replaceOpenDatePatch(nextOpen, now, 'automatic-empty');
                await writeState(tx, db, batch, state, patch);
            });
            emptyAdvanced.push({ batch: batch.id, from: date, openDate: nextOpen, moved });
            logger.info('inventory_auto_close_empty_advance', { batch: batch.id, from: date, openDate: nextOpen, moved });
        } catch (error) {
            failures.push({ batch: batch.id, error: error.message });
            logger.error('inventory_auto_close_empty_failed', { batch: batch.id, error: error.message });
        }
    }
    return { emptyAdvanced, skipped, failures };
}
