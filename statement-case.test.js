import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    applySentRegistration,
    buildStatementTables,
    buildStatementWorkbook,
    caseDocumentId,
    fingerprintOf,
    formatCardAmount,
    mergeCaseDocs,
    payableAmount,
    dispatchHotelName,
    publishSnapshot,
    renderStatementHtml,
    snapshotFromParts,
    statementDeleteBlockReason,
    statementDeleteConfirmText,
    statementFileBase,
    statementFileLabel,
    mergeBillingMonthDuplicates,
    statementBillingMonth,
} from './statement-case.js';
import { statementFileBase as cloudFileBase } from './firebase-signature/functions/lib/statement-case.js';
import { createFirestoreRepository, createLocalRepository } from './statement-store.js';
import { ledger } from './receivables-core.js';

function sample(overrides = {}) {
    return snapshotFromParts({
        customerKey: '驗證飯店',
        startDate: '2026-10-01',
        endDate: '2026-10-25',
        lineRecipient: '採購窗口',
        profile: {
            name: '驗證飯店股份有限公司',
            taxId: '12345678',
            contact: '採購窗口',
            phone: '07-0000000',
            address: '高雄市',
            terms: '月結 30 天',
            method: '銀行匯款',
        },
        departments: [{
            name: '驗證飯店 房務',
            total: 2000,
            summary: [
                { item: '浴巾', qty: 10, price: 20, amt: 200 },
                { item: '床單', qty: 30, price: 60, amt: 1800 },
            ],
            records: [
                { date: '2026-10-02', item: '浴巾', qty: 10, price: 20, amt: 200, docId: 'a' },
                { date: '2026-10-03', item: '床單', qty: 30, price: 60, amt: 1800, docId: 'b' },
            ],
        }],
        totals: {
            grandTotal: 2000,
            rounded: 2000,
            managementFee: { percent: '', amount: 0 },
            rebate: { percent: '', amount: 0 },
            afterRebate: 2000,
            tax: 100,
        },
        ...overrides,
    });
}

function changed() {
    const next = sample();
    next.departments[0].summary[0].qty = 11;
    next.departments[0].summary[0].amt = 220;
    next.departments[0].records[0].qty = 11;
    next.departments[0].records[0].amt = 220;
    next.departments[0].total = 2020;
    next.totals.grandTotal = 2020;
    next.totals.rounded = 2020;
    next.totals.afterRebate = 2020;
    next.totals.tax = 101;
    return snapshotFromParts(next);
}

function memoryStorage() {
    const map = new Map();
    return {
        getItem(key) { return map.has(key) ? map.get(key) : null; },
        setItem(key, value) { map.set(key, String(value)); },
    };
}

function memoryFirestore(options = {}) {
    const paths = new Map();
    let failures = options.failures || 0;
    const api = {
        fail(count) { failures = count; },
    };
    const fns = {
        doc(_db, collection, id) { return { id, path: `${collection}/${id}` }; },
        collection() { return { kind: 'collection' }; },
        query(ref, ...clauses) { return { kind: 'query', clauses }; },
        where(field, op, value) { return { field, op, value }; },
        async getDocsFromServer() {
            return {
                docs: [...paths.entries()]
                    .filter(([path]) => path.startsWith('statement_cases/'))
                    .map(([path, data]) => ({ id: path.slice('statement_cases/'.length), data: () => structuredClone(data) })),
            };
        },
        async runTransaction(_db, fn) {
            if (failures > 0) {
                failures -= 1;
                throw new Error('network down');
            }
            const tx = {
                async get(ref) {
                    const data = paths.get(ref.path);
                    return { exists: () => data != null, data: () => structuredClone(data) };
                },
                set(ref, data) { paths.set(ref.path, structuredClone(data)); },
                delete(ref) { paths.delete(ref.path); },
            };
            return fn(tx);
        },
    };
    return {
        db: {},
        fns,
        paths,
        get docs() {
            const cases = new Map();
            for (const [path, data] of paths) {
                if (path.startsWith('statement_cases/')) cases.set(path.slice('statement_cases/'.length), data);
            }
            return cases;
        },
        ...api,
    };
}

test('產生對帳單會進送件案件，同一內容不新增版本也不清掉已寄送', async () => {
    const first = await publishSnapshot(null, sample(), '2026-10-30T01:00:00.000Z');
    assert.equal(first.action, 'created');
    assert.equal(first.doc.latestVersion, 1);
    assert.equal(first.doc.state, 'pending');
    const sent = applySentRegistration(first.doc, 1, 'xlsx', '2026-10-30T02:00:00.000Z');
    assert.equal(sent.state, 'sent');
    assert.equal(sent.invoiceStatus, 'ready');
    const again = await publishSnapshot(sent, sample(), '2026-10-30T03:00:00.000Z');
    assert.equal(again.action, 'unchanged');
    assert.equal(again.doc.latestVersion, 1);
    assert.equal(again.doc.state, 'sent');
    assert.equal(again.doc.versions[0].sentAt, '2026-10-30T02:00:00.000Z');
});

test('手動再產生同一份內容會覆蓋上一份，不新增版本也不清掉已寄出', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore();
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const first = await repo.publish(sample(), '2026-10-30T01:00:00.000Z', { force: true });
    assert.equal(first.action, 'created');
    await repo.register(first.doc.id, 1, 'xlsx', '2026-10-30T02:00:00.000Z');
    const again = await repo.publish(sample(), '2026-10-30T03:00:00.000Z', { force: true });
    assert.equal(again.action, 'replaced');
    assert.equal(again.doc.latestVersion, 1);
    assert.equal(again.doc.state, 'sent');
    assert.equal(again.doc.invoiceStatus, 'ready');
    assert.equal(again.doc.versions[0].sentAt, '2026-10-30T02:00:00.000Z');
    assert.equal(again.doc.versions[0].createdAt, '2026-10-30T03:00:00.000Z');
    assert.equal(again.doc.updatedAt, '2026-10-30T03:00:00.000Z');
    const skipped = await publishSnapshot(again.doc, sample(), '2026-10-30T04:00:00.000Z');
    assert.equal(skipped.action, 'unchanged');
    assert.equal(skipped.doc.updatedAt, '2026-10-30T03:00:00.000Z');
});

test('內容變更且舊版已寄出時變成新版待重寄，並保留舊版寄送紀錄', async () => {
    const first = await publishSnapshot(null, sample(), '2026-10-30T01:00:00.000Z');
    const sent = applySentRegistration(first.doc, 1, 'pdf', '2026-10-30T02:00:00.000Z');
    const next = await publishSnapshot(sent, changed(), '2026-10-30T03:00:00.000Z');
    assert.equal(next.action, 'published');
    assert.equal(next.doc.latestVersion, 2);
    assert.equal(next.doc.state, 'resend');
    assert.equal(next.doc.invoiceStatus, 'none');
    assert.equal(next.doc.versions[0].sentAt, '2026-10-30T02:00:00.000Z');
    assert.equal(next.doc.versions[1].sentAt, null);
    await assert.rejects(() => Promise.resolve().then(() => applySentRegistration(next.doc, 1, 'xlsx', '2026-10-30T04:00:00.000Z')), /更新的版本/);
    const registered = applySentRegistration(next.doc, 2, 'xlsx', '2026-10-30T04:00:00.000Z');
    assert.equal(registered.state, 'sent');
    assert.equal(registered.versions[0].sentAt, '2026-10-30T02:00:00.000Z');
});

test('已開票的帳單不會被新內容覆蓋', async () => {
    const first = await publishSnapshot(null, sample(), '2026-10-30T01:00:00.000Z');
    const invoiced = { ...first.doc, invoiceStatus: 'invoiced', invoicedVersion: 1, state: 'sent' };
    const next = await publishSnapshot(invoiced, changed(), '2026-10-30T03:00:00.000Z');
    assert.equal(next.action, 'needs_review');
    assert.equal(next.doc.invoiceStatus, 'invoiced');
    assert.equal(next.doc.state, 'needs_review');
    assert.equal(next.doc.versions[0].snapshot.departments[0].summary[0].qty, 10);
    assert.equal(next.doc.versions[1].review, 'invoiced_diff');
    const sent = applySentRegistration(next.doc, 2, 'xlsx', '2026-10-30T04:00:00.000Z');
    assert.equal(sent.state, 'sent');
    assert.equal(sent.invoiceStatus, 'invoiced');
    assert.equal(sent.invoicedVersion, 1);
    assert.equal(sent.versions[1].review, 'invoiced_diff');
});

test('對帳單畫面與 Excel 用同一份品項、數量與含稅金額', async () => {
    const snapshot = sample();
    const html = renderStatementHtml(snapshot);
    assert.match(html, /驗證飯店股份有限公司/);
    assert.equal(dispatchHotelName({ customerKey: '天慕', customerName: '天慕股份有限公司' }), '天慕');
    assert.equal(statementFileBase(snapshot), '驗證飯店_11510');
    assert.equal(cloudFileBase(snapshot), statementFileBase(snapshot));
    assert.equal(statementFileLabel(snapshot), '驗證飯店');
    assert.equal(statementFileBase(snapshot).includes('驗證飯店股份有限公司'), false);
    assert.equal(statementFileBase({ customerKey: '承億', endDate: '2026-11-25', profile: { name: '承億酒店(股)公司' } }), '承億_11511');
    assert.equal(statementFileBase({ customerKey: '承億', endDate: '2027-03-31' }), '承億_11603');
    assert.equal(statementFileBase({ customerKey: '驛館-餐廳', endDate: '2026-11-25', profile: { name: '御盟國際驛館(股)公司高雄營業所' } }), '驛館餐廳_11511');
    assert.equal(statementFileBase({ customerKey: '然一-客衣', endDate: '2026-11-25' }), '然一客衣_11511');
    assert.equal(statementFileBase({ customerKey: '承億/A:館', endDate: '2026-11-25' }), '承億A館_11511');
    assert.match(html, /浴巾/);
    assert.match(html, /2,100/);
    assert.doesNotMatch(html, /示範/);
    const tables = buildStatementTables(snapshot);
    const sheet = tables.sheets[0];
    assert.equal(sheet.rows[sheet.monthlyEnd - 1][0], '部門合計');
    assert.equal(sheet.rows[sheet.monthlyEnd + 1][0], '02 交易明細');
    const workbook = buildStatementWorkbook({
        utils: {
            book_new: () => ({ SheetNames: [], Sheets: {} }),
            aoa_to_sheet(rows) {
                const ws = {};
                rows.forEach((row, r) => row.forEach((value, c) => {
                    ws[String.fromCharCode(65 + c) + (r + 1)] = { v: value };
                }));
                return ws;
            },
            book_append_sheet(wb, ws, name) { wb.SheetNames.push(name); wb.Sheets[name] = ws; },
            encode_cell: ({ r, c }) => String.fromCharCode(65 + c) + (r + 1),
        },
    }, snapshot);
    assert.equal(workbook.SheetNames[0], '結算總表');
    assert.equal(workbook.Sheets['結算總表'].B2.v, '驗證飯店股份有限公司');
    const flat = JSON.stringify(tables);
    assert.match(flat, /浴巾/);
    assert.match(flat, /驗證飯店 房務/);
    assert.equal(tables.totalRows.some(row => row[1] === '含稅總金額' && row[2] === payableAmount(snapshot)), true);
    assert.equal(formatCardAmount(payableAmount(snapshot)), 'NT$ 2,100');
    assert.equal(await fingerprintOf(snapshot), await fingerprintOf(sample()));
    assert.notEqual(await fingerprintOf(snapshot), await fingerprintOf(changed()));
});

test('雲端失敗時先留在這台電腦，恢復後送件中心看得到', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore({ failures: 1 });
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    await assert.rejects(() => repo.publish(sample(), '2026-10-30T01:00:00.000Z'), /network down/);
    const blocked = memoryFirestore({ failures: 5 });
    const pendingRepo = createFirestoreRepository(blocked.db, blocked.fns, storage);
    const pending = await pendingRepo.list();
    assert.equal(pending.cases.length, 1);
    assert.equal(pending.cases[0].cloudPending, true);
    assert.equal(pending.cases[0].customerName, '驗證飯店股份有限公司');
    const recovered = await repo.list();
    assert.equal(recovered.cases.length, 1);
    assert.equal(recovered.cases[0].cloudPending, false);
    assert.equal(recovered.cases[0].state, 'pending');
    const id = await caseDocumentId('驗證飯店', '2026-10-01', '2026-10-25');
    assert.equal(backend.docs.has(id), true);
});

test('寄出登記暫時寫不進雲端時，這台電腦仍顯示已登記', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore();
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const created = await repo.publish(sample(), '2026-10-30T01:00:00.000Z');
    backend.fail(20);
    await assert.rejects(() => repo.register(created.doc.id, 1, 'xlsx', '2026-10-30T02:00:00.000Z'), /network down/);
    const view = await repo.list();
    assert.equal(view.cases.length, 1);
    assert.equal(view.cases[0].state, 'sent');
    assert.equal(view.cases[0].cloudPending, true);
    assert.equal(view.cases[0].versions[0].sentAt, '2026-10-30T02:00:00.000Z');
});

test('本機送件庫可以登記已寄出，且不會把下載當成寄出', async () => {
    const repo = createLocalRepository(memoryStorage());
    const created = await repo.publish(sample(), '2026-10-30T01:00:00.000Z');
    assert.equal(created.doc.state, 'pending');
    const listed = await repo.list();
    assert.equal(listed[0].state, 'pending');
    const sent = await repo.register(created.doc.id, 1, 'xlsx', '2026-10-30T02:00:00.000Z');
    assert.equal(sent.state, 'sent');
    assert.equal(sent.versions[0].sentFormat, 'xlsx');
});

test('合併時保留已寄出紀錄', async () => {
    const created = await publishSnapshot(null, sample(), '2026-10-30T01:00:00.000Z');
    const remote = applySentRegistration({ ...created.doc, id: 'case_x' }, 1, 'xlsx', '2026-10-30T02:00:00.000Z');
    const local = { ...created.doc, id: 'case_x', state: 'pending', updatedAt: '2026-10-30T03:00:00.000Z' };
    const merged = mergeCaseDocs(remote, local);
    assert.equal(merged.state, 'sent');
    assert.equal(merged.versions[0].sentAt, '2026-10-30T02:00:00.000Z');
    assert.equal(merged.cloudPending, false);
});

test('財務搜尋修正仍在，送件頁不再使用示範飯店', () => {
    const finance = fs.readFileSync(new URL('./finance.html', import.meta.url), 'utf8');
    const dashboard = fs.readFileSync(new URL('./finance-dashboard.html', import.meta.url), 'utf8');
    const dispatch = fs.readFileSync(new URL('./statement-dispatch.html', import.meta.url), 'utf8');
    assert.match(finance, /id="keywordFilter"/);
    assert.match(finance, /setHotelKeywordComposing/);
    assert.match(finance, /oncompositionend="setHotelKeywordComposing\(false\)"/);
    assert.match(finance, /id="settlementHotelSearch"/);
    assert.match(finance, /filterSettlementHotelRows/);
    assert.match(finance, /statementRepo\.publish\(snapshot, new Date\(\)\.toISOString\(\), \{ force: true \}\)/);
    assert.match(finance, /貨款登記已改成新的金額/);
    assert.match(finance, /已經開發票，貨款登記維持原金額/);
    assert.match(finance, /已經有入帳紀錄，貨款登記維持原金額/);
    assert.match(finance, /renderStatementHtml/);
    assert.match(finance, /createFirestoreRepository/);
    assert.doesNotMatch(dispatch, /示範飯店/);
    assert.doesNotMatch(dispatch, /介面模擬/);
    assert.match(dispatch, /statement-case\.js/);
    assert.match(dashboard, /statement-dispatch\.html/);
    assert.doesNotMatch(dashboard, /尚不能實際寄送/);
    assert.match(dispatch, /textContent = '刪除'/);
    assert.match(dispatch, /statementDeleteConfirmText\(item\)/);
    const receivables = fs.readFileSync(new URL('./receivables-ui.js', import.meta.url), 'utf8');
    assert.match(receivables, /data-delete=/);
    assert.match(receivables, /statementDeleteConfirmText\(c\)/);
});

test('還沒開發票也還沒入帳時，重新產生會把同一筆貨款改成新金額', async () => {
    const first = await publishSnapshot(null, sample(), '2026-11-01T00:00:00.000Z');
    const sent = applySentRegistration(first.doc, 1, 'xlsx', '2026-11-02T00:00:00.000Z');
    assert.equal(ledger(sent).amount, 2100);
    const next = await publishSnapshot(sent, changed(), '2026-11-03T00:00:00.000Z', { force: true });
    assert.equal(next.action, 'replaced');
    assert.equal(next.ledgerSynced, true);
    assert.equal(next.doc.latestVersion, 1);
    assert.equal(next.doc.versions.length, 1);
    assert.equal(next.doc.versions[0].sentAt, '2026-11-02T00:00:00.000Z');
    assert.equal(ledger(next.doc).amount, payableAmount(changed()));
    assert.equal(ledger(next.doc).pending, false);
    const id = await caseDocumentId('驗證飯店', '2026-10-01', '2026-10-25');
    assert.equal(await caseDocumentId(next.doc.customerKey, next.doc.startDate, next.doc.endDate), id);
    const withoutForce = await publishSnapshot(sent, changed(), '2026-11-03T00:00:00.000Z');
    assert.equal(withoutForce.doc.latestVersion, 2);
    assert.equal(ledger(withoutForce.doc).amount, 2100);
});

test('已開發票或已入帳時，重新產生不改貨款金額', async () => {
    const first = await publishSnapshot(null, sample(), '2026-11-01T00:00:00.000Z');
    const sent = applySentRegistration(first.doc, 1, 'xlsx', '2026-11-02T00:00:00.000Z');
    const invoiced = { ...sent, invoiceStatus: 'invoiced', invoiceRecord: { number: 'AB12345678' }, invoicedVersion: 1 };
    const reviewed = await publishSnapshot(invoiced, changed(), '2026-11-03T00:00:00.000Z', { force: true });
    assert.equal(reviewed.action, 'needs_review');
    assert.equal(reviewed.ledgerSynced, false);
    assert.equal(ledger(reviewed.doc).amount, 2100);
    assert.equal(reviewed.doc.versions[0].snapshot.totals.afterRebate, 2000);
    const paid = { ...sent, paymentConfirmation: { version: 1, at: '2026-11-02T00:00:00.000Z' } };
    const locked = await publishSnapshot(paid, changed(), '2026-11-03T00:00:00.000Z', { force: true });
    assert.equal(locked.action, 'payment_locked');
    assert.equal(locked.ledgerSynced, false);
    assert.equal(ledger(locked.doc).amount, 2100);
    assert.equal(ledger(locked.doc).pending, true);
    assert.equal(locked.doc.versions[0].snapshot.totals.afterRebate, 2000);
    assert.equal(locked.doc.versions[1].snapshot.totals.afterRebate, 2020);
});

test('未開票的帳單可以刪，已開發票或已入帳的不能刪', async () => {
    const created = await publishSnapshot(null, sample(), '2026-11-25T01:00:00.000Z');
    assert.equal(statementDeleteBlockReason(created.doc), '');
    const sent = applySentRegistration(created.doc, 1, 'xlsx', '2026-11-25T02:00:00.000Z');
    assert.equal(statementDeleteBlockReason(sent), '');
    assert.match(statementDeleteConfirmText(sent), /確定刪除這份對帳單/);
    assert.match(statementDeleteConfirmText(sent), /飯店：驗證飯店/);
    assert.match(statementDeleteConfirmText(sent), /區間：2026\/10\/01－2026\/10\/25/);
    assert.match(statementDeleteConfirmText(sent), /金額：NT\$ 2,100/);
    assert.match(statementDeleteBlockReason({ ...sent, invoiceStatus: 'invoiced', invoiceRecord: { number: 'AB12345678' }, invoicedVersion: 1 }), /發票/);
    assert.match(statementDeleteBlockReason({ ...sent, paymentConfirmation: { version: 1 } }), /入帳/);
    assert.match(statementDeleteBlockReason({ ...sent, collectionRecord: { receivedAmount: 2100, receivedDate: '2026-11-20' } }), /入帳/);
    assert.equal(statementDeleteBlockReason({ ...sent, collectionRecord: { issuer: '百麒國際', receivedAmount: '', receivedDate: '' } }), '');
});

test('刪除會拿掉送件案件、自動產生標記和良西+良一成員標記，刪完可以再產生', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore();
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const snapshot = sample({ customerKey: '良西+良一', startDate: '2026-10-26', endDate: '2026-11-25' });
    const created = await repo.publish(snapshot, '2026-11-25T01:00:00.000Z');
    const id = created.doc.id;
    const sent = applySentRegistration({ ...created.doc, id }, 1, 'xlsx', '2026-11-25T02:00:00.000Z');
    backend.paths.set(`statement_cases/${id}`, sent);
    backend.paths.set(`statement_auto_runs/${id}`, { status: 'completed', caseId: id });
    const liangxi = await caseDocumentId('良西', snapshot.startDate, snapshot.endDate);
    const liangyi = await caseDocumentId('良一', snapshot.startDate, snapshot.endDate);
    backend.paths.set(`statement_auto_runs/${liangxi}`, { status: 'completed', combinedCaseId: id, customerKey: '良西' });
    backend.paths.set(`statement_auto_runs/${liangyi}`, { status: 'completed', combinedCaseId: id, customerKey: '良一' });
    backend.paths.set('statement_auto_runs/other-hotel', { status: 'completed', combinedCaseId: id });
    backend.paths.set(`statement_cases/${id}`, { ...sent, invoiceStatus: 'invoiced', invoiceNumber: 'AB12345678', invoicedVersion: 1 });
    await assert.rejects(() => repo.remove(id), /發票/);
    assert.equal(backend.paths.has(`statement_cases/${id}`), true);
    assert.equal(backend.paths.has(`statement_auto_runs/${liangxi}`), true);
    backend.paths.set(`statement_cases/${id}`, sent);
    await repo.remove(id);
    assert.equal(backend.paths.has(`statement_cases/${id}`), false);
    assert.equal(backend.paths.has(`statement_auto_runs/${id}`), false);
    assert.equal(backend.paths.has(`statement_auto_runs/${liangxi}`), false);
    assert.equal(backend.paths.has(`statement_auto_runs/${liangyi}`), false);
    assert.equal(backend.paths.has('statement_auto_runs/other-hotel'), true);
    const again = await repo.publish(snapshot, '2026-11-25T03:00:00.000Z', { force: true });
    assert.equal(again.action, 'created');
    assert.equal(again.doc.latestVersion, 1);
    assert.equal(again.doc.state, 'pending');
    const listed = await repo.list();
    assert.equal(listed.cases.length, 1);
    assert.equal(listed.cases[0].customerKey, '良西+良一');
});

function boli(startDate, amount) {
    return snapshotFromParts({
        customerKey: '鉑麗',
        startDate,
        endDate: '2026-12-25',
        lineRecipient: startDate === '2026-12-01' ? '鉑麗-楊文仁' : '文仁',
        profile: {
            name: '元盛葡萄貴興股份有限公司晉理分公司',
            taxId: '12345678',
            contact: '楊文仁',
            phone: '07-0000000',
            address: '高雄市',
            terms: '月結',
            method: '匯款',
        },
        departments: [{
            name: '鉑麗 房務',
            total: amount,
            summary: [{ item: '床單', qty: 1, price: amount, amt: amount }],
            records: [{ date: startDate, item: '床單', qty: 1, price: amount, amt: amount, docId: startDate }],
        }],
        totals: {
            grandTotal: amount,
            rounded: amount,
            managementFee: { percent: '', amount: 0 },
            rebate: { percent: '', amount: 0 },
            afterRebate: amount,
            tax: Math.round(amount * 0.05),
        },
    });
}

test('帳款月份看結束日，25號結與月底結的不同月份不會併成同一筆', () => {
    assert.equal(statementBillingMonth('2026-12-25'), '2026-12');
    assert.equal(statementBillingMonth('2026/12/25'), '2026-12');
    assert.equal(statementBillingMonth({ endDate: '2026-11-25' }), '2026-11');
    assert.equal(statementBillingMonth('2026-12-31'), '2026-12');
    assert.equal(statementBillingMonth('2026-11-30'), '2026-11');
});

test('同一客戶同一帳款月份改日期再產生會覆蓋原案件，不會多一筆', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore();
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const first = await repo.publish(boli('2026-11-26', 146309), '2026-12-25T08:00:00.000Z', { force: true });
    await repo.register(first.doc.id, 1, 'xlsx', '2026-12-25T08:11:00.000Z');
    const second = await repo.publish(boli('2026-12-01', 127385), '2026-12-27T03:49:00.000Z', { force: true });
    assert.equal(second.doc.id, first.doc.id);
    assert.equal(second.doc.startDate, '2026-12-01');
    assert.equal(second.doc.endDate, '2026-12-25');
    assert.equal(ledger(second.doc).amount, payableAmount(boli('2026-12-01', 127385)));
    const listed = await repo.list({ month: '2026-12' });
    assert.equal(listed.cases.length, 1);
    assert.equal(listed.cases[0].id, first.doc.id);
    const novemberSnapshot = snapshotFromParts({ ...boli('2026-10-26', 1000), startDate: '2026-10-26', endDate: '2026-11-25' });
    const november = await repo.publish(novemberSnapshot, '2026-11-25T01:00:00.000Z', { force: true });
    assert.notEqual(november.doc.id, first.doc.id);
    assert.equal((await repo.list({ month: '2026-12' })).cases.length, 1);
    assert.equal((await repo.list({ month: '2026-11' })).cases.length, 1);
});

test('既有同月兩筆會在讀取時合併，發票號碼留在存活案件上', async () => {
    const older = await publishSnapshot(null, boli('2026-11-26', 146309), '2026-12-25T08:00:00.000Z');
    const newer = await publishSnapshot(null, boli('2026-12-01', 127385), '2026-12-27T03:00:00.000Z');
    const olderSent = applySentRegistration({ ...older.doc, id: 'case_old' }, 1, 'xlsx', '2026-12-25T08:11:00.000Z');
    const newerSent = applySentRegistration({ ...newer.doc, id: 'case_new' }, 1, 'xlsx', '2026-12-27T03:49:00.000Z');
    const invoiced = {
        ...newerSent,
        invoiceStatus: 'invoiced',
        invoicedVersion: 1,
        invoiceNumber: 'HW14208935',
        invoiceDate: '2026-12-28',
        invoiceRecord: { number: 'HW14208935', date: '2026-12-28', amount: payableAmount(boli('2026-12-01', 127385)), version: 1 },
    };
    const merged = mergeBillingMonthDuplicates([olderSent, invoiced], '2026-12-30T00:00:00.000Z');
    assert.equal(merged.survivor.id, 'case_new');
    assert.equal(merged.survivor.invoiceNumber, 'HW14208935');
    assert.equal(merged.survivor.invoiceDate, '2026-12-28');
    assert.equal(merged.survivor.startDate, '2026-12-01');
    assert.equal(merged.superseded.length, 1);
    assert.equal(merged.superseded[0].id, 'case_old');
    assert.equal(merged.superseded[0].supersededBy, 'case_new');
    assert.equal(ledger(merged.survivor).amount, payableAmount(boli('2026-12-01', 127385)));

    const storage = memoryStorage();
    const backend = memoryFirestore();
    backend.paths.set('statement_cases/case_old', olderSent);
    backend.paths.set('statement_cases/case_new', invoiced);
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const listed = await repo.list({ skipFlush: true, month: '2026-12' });
    assert.equal(listed.cases.length, 1);
    assert.equal(listed.cases[0].invoiceNumber, 'HW14208935');
    assert.equal(backend.paths.get('statement_cases/case_old').supersededBy, 'case_new');
    assert.equal(backend.paths.get('statement_cases/case_new').invoiceNumber, 'HW14208935');
});

test('舊案有發票、新案沒有時，合併後仍保留發票並標示開票後有變', async () => {
    const older = await publishSnapshot(null, boli('2026-11-26', 146309), '2026-12-25T08:00:00.000Z');
    const newer = await publishSnapshot(null, boli('2026-12-01', 127385), '2026-12-27T03:00:00.000Z');
    const olderSent = applySentRegistration({ ...older.doc, id: 'case_old' }, 1, 'xlsx', '2026-12-25T08:11:00.000Z');
    const newerSent = applySentRegistration({ ...newer.doc, id: 'case_new' }, 1, 'xlsx', '2026-12-27T03:49:00.000Z');
    const invoicedOld = {
        ...olderSent,
        invoiceStatus: 'invoiced',
        invoicedVersion: 1,
        invoiceNumber: 'HW14208935',
        invoiceDate: '2026-12-28',
        invoiceRecord: { number: 'HW14208935', date: '2026-12-28', amount: payableAmount(boli('2026-11-26', 146309)), version: 1 },
    };
    const merged = mergeBillingMonthDuplicates([invoicedOld, newerSent], '2026-12-30T00:00:00.000Z');
    assert.equal(merged.survivor.id, 'case_new');
    assert.equal(merged.survivor.invoiceNumber, 'HW14208935');
    assert.equal(merged.survivor.invoiceStatus, 'invoiced');
    assert.ok(Number(merged.survivor.latestVersion) > Number(merged.survivor.invoicedVersion));
    assert.equal(merged.survivor.state, 'sent');
});

test('不同部門的同一帳款月份仍是兩筆，入帳確認會對到合併後的版本', async () => {
    const storage = memoryStorage();
    const backend = memoryFirestore();
    const repo = createFirestoreRepository(backend.db, backend.fns, storage);
    const hotel = await repo.publish(snapshotFromParts({ ...boli('2026-12-01', 1000), customerKey: '然一' }), '2026-12-25T01:00:00.000Z', { force: true });
    const guest = await repo.publish(snapshotFromParts({ ...boli('2026-12-01', 2000), customerKey: '然一-客衣' }), '2026-12-25T01:00:00.000Z', { force: true });
    assert.notEqual(hotel.doc.id, guest.doc.id);
    assert.equal((await repo.list({ month: '2026-12' })).cases.length, 2);

    const older = await publishSnapshot(null, boli('2026-11-26', 146309), '2026-12-25T08:00:00.000Z');
    const newer = await publishSnapshot(null, boli('2026-12-01', 127385), '2026-12-27T03:00:00.000Z');
    const olderSent = applySentRegistration({ ...older.doc, id: 'case_old' }, 1, 'xlsx', '2026-12-25T08:11:00.000Z');
    const newerSent = {
        ...applySentRegistration({ ...newer.doc, id: 'case_new' }, 1, 'xlsx', '2026-12-27T03:49:00.000Z'),
        paymentConfirmation: { version: 1, at: '2026-12-29T00:00:00.000Z' },
        collectionRecord: { receivedAmount: 133754, receivedDate: '2026-12-29' },
    };
    const merged = mergeBillingMonthDuplicates([olderSent, newerSent], '2026-12-30T00:00:00.000Z');
    assert.equal(merged.survivor.id, 'case_new');
    assert.equal(merged.survivor.paymentConfirmation.version, merged.survivor.latestVersion);
    assert.equal(merged.survivor.collectionRecord.receivedAmount, 133754);
});
