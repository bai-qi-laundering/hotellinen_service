// 一次性：把程式內的預設結帳日（歐遊、捷中正 1 號；鉑麗、鴨點棧、雅樂月底；H2O、天慕 25 號）
// 寫進財務頁的「飯店結帳日管理」設定，讓設定和現在實際出帳一致。之後財務頁的設定優先、每家都能改。
// 在 firebase-signature/functions 執行，需要 gcloud application-default 登入。
//   只列出：node scripts/bake-billing-days.mjs
//   寫入：  node scripts/bake-billing-days.mjs --apply
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { canonicalHotelKeyword, pinnedBillingGroup } from '../lib/auto-close.js';

const apply = process.argv.includes('--apply');
initializeApp({ credential: applicationDefault(), projectId: 'hotel-inventory-3a1ad' });
const db = getFirestore();
const ref = db.collection('inventory_config').doc('finance_settlement_groups');
const [settings, template] = await Promise.all([ref.get(), db.collection('inventory_config').doc('master_template').get()]);
const groups = (settings.exists && settings.data().groups) || {};
const names = new Set([
    ...Object.keys(groups),
    ...((template.exists && template.data().items) || []).map(row => String(row.baseName || '').trim()).filter(Boolean),
    '歐遊', '捷中正', '天慕', '鉑麗', 'H2O',
]);
const label = { '25th': '25 號', month: '月底', '1st': '1 號', '': '未設定' };
const changes = {};
for (const name of [...names].sort()) {
    const key = canonicalHotelKeyword(name);
    if (key.includes('H2O') && key.includes('西餐')) continue; // 跟著 H2O
    const pinned = pinnedBillingGroup(key);
    if (!pinned) continue;
    const current = Object.hasOwn(groups, name) ? groups[name] : undefined;
    if (current === pinned) continue;
    changes[name] = pinned;
    console.log(`${name}：${current === undefined ? '沒有設定' : label[current] ?? current} → ${label[pinned]}`);
}
if (!Object.keys(changes).length) { console.log('設定已經和現在的結帳日一致，不需要寫入。'); process.exit(0); }
if (!apply) { console.log('\n只列出，沒有寫入。確認後加 --apply'); process.exit(0); }
await ref.set({ groups: { ...groups, ...changes }, updatedAt: new Date().toISOString() }, { merge: true });
console.log(`\n已寫入 ${Object.keys(changes).length} 家。之後財務頁的設定優先，每家都能改。`);
