// 一次性：把現有批次狀態換算成「開放單據日期」並建立 inventory_config/open_dates 摘要。
// 預設只列出結果、不寫入；確認後加 --apply。
// 在 firebase-signature/functions 執行，需要 Firebase Admin 權限（gcloud auth application-default login）。
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import '../lib/flower-branch.js';
import '../lib/inventory-open-date.js';

const O = globalThis.InventoryOpenDate;
const apply = process.argv.includes('--apply');
const days = Number(process.env.BATCH_LOOKBACK_DAYS || 30);
if (!Number.isInteger(days) || days < 1 || days > 180) throw Error('BATCH_LOOKBACK_DAYS must be 1..180');
const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

initializeApp({ credential: applicationDefault(), projectId: 'hotel-inventory-3a1ad' });
const db = getFirestore();
const [template, states, receipts, inventory] = await Promise.all([
    db.collection('inventory_config').doc('master_template').get(),
    db.collection(O.STATE_COLLECTION).get(),
    db.collection('logistics_records').where('date', '>=', since).get(),
    db.collection('inventory_records').where('date', '>=', since).get(),
]);
const schedules = template.data()?.deliverySchedules || [];
const rows = template.data()?.items || [];

const batches = new Map();
const touch = batch => {
    if (!batches.has(batch.id)) batches.set(batch.id, { batch, state: {}, signed: null, entries: new Set() });
    return batches.get(batch.id);
};
// 既有狀態：舊版以實體飯店為 ID，部門日期記在 departmentLockedDates。
for (const doc of states.docs) {
    const data = doc.data(), batch = O.batchFor(doc.id, '房務', schedules);
    if (batch && batch.id === doc.id) touch(batch).state = data;
}
for (const doc of receipts.docs) {
    const data = doc.data();
    if (!O.signed(data)) continue;
    const { base, department } = O.receiptBase(data.hotelKeyword, data.deptName);
    const batch = O.batchFor(base, department, schedules), date = O.day(data.date);
    if (!batch || !date) continue;
    const row = touch(batch);
    if (!row.signed || date > row.signed.date) row.signed = { date, id: doc.id };
}
for (const doc of inventory.docs) {
    const data = doc.data();
    if (!O.filled(data.count) && !O.filled(data.doubleCount)) continue;
    const row = rows.find(r => r.hotel === data.hotel);
    const batch = row ? O.batchFor(row.baseName, row.deptName, schedules) : null;
    if (batch) touch(batch).entries.add(O.day(data.date));
}

const plan = [], conflicts = [], missing = [];
const kept = [];
for (const { batch, state, signed, entries } of batches.values()) {
    // 函式部署後已由簽收、自動結單或老闆頁設定的日期，不覆蓋。
    if (O.day(state.openDate) && ['signature', 'automatic', 'boss', 'revert'].includes(state.openSetBy)) { kept.push(batch.id); continue; }
    const latest = [O.day(state.latestSignedReceiptDate), signed?.date || ''].sort().pop();
    if (!latest) { missing.push(batch.id); continue; }
    const latestId = signed && signed.date === latest ? signed.id : state.latestSignedReceiptId || '';
    const started = [...entries].filter(d => d > latest).sort();
    if (started.length > 1) { conflicts.push({ batch: batch.id, latest, dates: started }); continue; }
    const openDate = started[0] || O.nextOpenDate(latest, batch, schedules);
    plan.push({ batch, latest, latestId, openDate, started: !!started[0] });
}
console.log(JSON.stringify({
    since, receiptsRead: receipts.size, inventoryRead: inventory.size,
    open: plan.map(p => ({ batch: p.batch.id, signed: p.latest, openDate: p.openDate, hasEntries: p.started })),
    conflicts, noSignedReceipt: missing, alreadySetByCloud: kept,
}, null, 2));
if (conflicts.length) console.log('上列 conflicts 有多個未結日期，不會自動寫入；部署後請在老闆頁設定這幾家的開放日期。');
if (missing.length) console.log('noSignedReceipt 近期沒有簽收單，不會寫入；部署後請在老闆頁設定。');
if (!apply) { console.log('Dry run only. No Firestore documents were changed.'); process.exit(0); }

const now = Date.now(), summary = {};
const writer = db.bulkWriter();
for (const p of plan) {
    const patch = {
        latestSignedReceiptDate: p.latest, latestSignedReceiptId: p.latestId,
        openDate: p.openDate, openStartedAt: p.started ? now : null, openSetBy: 'migration',
        lockedDate: p.openDate, lockedDepartment: '', departmentLockedDates: null,
        hotel: p.batch.key, department: p.batch.department, needsReview: '', updatedAt: now,
    };
    writer.set(db.collection(O.STATE_COLLECTION).doc(p.batch.id), patch, { merge: true });
    summary[p.batch.id] = O.summaryEntry(patch, p.batch);
}
writer.set(db.collection(O.SUMMARY_PATH[0]).doc(O.SUMMARY_PATH[1]), { batches: summary }, { merge: true });
await writer.close();
console.log(`Wrote ${plan.length} open dates.`);
