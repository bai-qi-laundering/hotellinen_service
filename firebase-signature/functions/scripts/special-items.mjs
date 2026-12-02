// 查詢或刪除特處品項（special_items）。在 firebase-signature/functions 執行，需要 gcloud application-default 登入。
//   列出：node scripts/special-items.mjs 巨蛋 特處床裙
//   刪除：node scripts/special-items.mjs 巨蛋 特處床裙 --delete <id>
// 刪除和後台「刪除」一樣：標記 deleted 並記錄歷史，資料保留可查。已送出的不刪（盤點數量已寫入）。
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const [hotel, item] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const deleteIndex = process.argv.indexOf('--delete');
const deleteId = deleteIndex > 0 ? process.argv[deleteIndex + 1] : '';
if (!hotel || !item) {
    console.log('用法：node scripts/special-items.mjs 飯店 品項 [--delete 編號]');
    process.exit(1);
}
initializeApp({ credential: applicationDefault(), projectId: 'hotel-inventory-3a1ad' });
const db = getFirestore();
const snap = await db.collection('special_items').where('hotel', '==', hotel).get();
const rows = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }))
    .filter(row => row.item === item || row.officeName === item)
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
if (!rows.length) { console.log(`找不到 ${hotel} ${item}`); process.exit(0); }
const short = value => String(value || '').replace('T', ' ').slice(5, 16);
for (const row of rows) {
    console.log([
        `編號 ${row.id}`,
        row.deleted ? `【已刪除 ${short(row.deletedAt)}】` : `狀態 ${row.status}`,
        `數量 ${row.qty}`,
        `收件 ${row.receivedDate || '空白'}`,
        `第 ${row.round || 1} 輪`,
        row.splitOf ? `拆分自 ${row.splitOf}` : '',
        row.sentAt ? `送出 ${short(row.sentAt)}` : '',
    ].filter(Boolean).join('｜'));
    console.log('   歷程：' + (row.history || []).map(event => `${short(event.time)} ${event.type}${event.qty != null ? '×' + event.qty : ''}`).join(' → '));
}
if (!deleteId) { console.log('\n只列出，沒有刪除。確認要刪的編號後加上 --delete 編號'); process.exit(0); }

const ref = db.collection('special_items').doc(deleteId);
await db.runTransaction(async tx => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new Error('找不到這個編號');
    const data = doc.data();
    if (data.hotel !== hotel || (data.item !== item && data.officeName !== item)) throw new Error('這個編號不是 ' + hotel + ' ' + item);
    if (data.deleted) throw new Error('這筆已經刪除');
    if (data.status === '已送出') throw new Error('這筆已送出，盤點數量已寫入，請由後台處理');
    const time = new Date().toISOString();
    tx.set(ref, {
        deleted: true,
        deletedAt: time,
        history: [...(data.history || []), { type: 'deleted', time, qty: data.qty, round: data.round || 1 }],
        edits: [...(data.edits || []), { time, before: { hotel: data.hotel, item: data.item, qty: data.qty, foldSignedAt: data.foldSignedAt || '', foldSignature: data.foldSignature || '' },
            after: { hotel: data.hotel, item: data.item, qty: data.qty, foldSignedAt: data.foldSignedAt || '', foldSignature: data.foldSignature || '' }, clearedSignature: false, deleted: true }],
    }, { merge: true });
});
console.log(`\n已刪除 ${deleteId}，辦公室頁面會自動消失。`);
