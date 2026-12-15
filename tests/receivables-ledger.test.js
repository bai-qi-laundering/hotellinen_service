import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import XLSX from 'xlsx';
import { publishSnapshot, applySentRegistration } from '../statement-case.js';
import { applyLedger, invoiceState, matchesLedgerFilter, paymentRegistered, invoiceEverVoided } from '../receivables-core.js';
import { LEDGER_EXPORT_COLUMNS, buildLedgerWorkbook, ledgerExportMatrix } from '../receivables-export.js';

const snapshot = (amount = 100) => ({
    customerKey: '富野',
    startDate: '2026-10-26',
    endDate: '2026-11-25',
    profile: { name: '富野大飯店' },
    departments: [{ name: '房務', summary: [], records: [] }],
    totals: { afterRebate: amount, tax: 5 },
});

async function sent() {
    const { doc } = await publishSnapshot(null, snapshot(), '2026-11-25');
    return applySentRegistration(doc, 1, 'xlsx', '2026-11-25');
}

async function invoiced() {
    const doc = await sent();
    return applyLedger(doc, 1, 'invoice', { number: 'AB12345678', method: 'manual', date: '2026-11-25' }, '2026-11-25T03:00:00Z');
}

const filtersOf = doc => ['未開票', '報廢過', '未收款', '已收款'].filter(name => matchesLedgerFilter(doc, name));

test('篩選：未開票、已開未收、已收款、作廢後重開', async () => {
    const plain = await sent();
    assert.equal(invoiceState(plain), '未開票');
    assert.equal(paymentRegistered(plain), false);
    assert.deepEqual(filtersOf(plain), ['未開票']);
    assert.equal(matchesLedgerFilter(plain, '全部'), true);
    assert.equal(matchesLedgerFilter(plain, ''), true);

    const open = await invoiced();
    assert.deepEqual(filtersOf(open), ['未收款']);

    const changed = (await publishSnapshot(open, snapshot(200), '2026-11-26')).doc;
    assert.equal(invoiceState(changed), '開票後有變');
    assert.deepEqual(filtersOf(changed), ['未收款']);

    const paid = applyLedger(open, 1, 'collection', { receivedAmount: '105', receivedDate: '2026-11-28', remark: '  已入帳  ' }, '2026-11-28T01:00:00Z');
    assert.equal(paid.collectionRecord.remark, '已入帳');
    assert.equal(paid.collectionRecord.receivedAmount, 105);
    assert.equal(paymentRegistered(paid), true);
    assert.deepEqual(filtersOf(paid), ['已收款']);

    const bankOnly = applyLedger(open, 1, 'collection', { bank: '台灣銀行', branch: '高雄', receivedAmount: '' }, 'now');
    assert.equal(paymentRegistered(bankOnly), false);
    assert.deepEqual(filtersOf(bankOnly), ['未收款']);

    const zero = applyLedger(open, 1, 'collection', { receivedAmount: '0' }, 'now');
    assert.equal(paymentRegistered(zero), false);
    assert.deepEqual(filtersOf(zero), ['未收款']);

    const partial = applyLedger(open, 1, 'collection', { receivedAmount: '1' }, 'now');
    assert.deepEqual(filtersOf(partial), ['已收款']);
});

test('報廢過看 invoiceHistory，作廢後未重開算未開票，重開後仍算報廢過', async () => {
    const open = await invoiced();
    const voided = applyLedger(open, 1, 'voidInvoice', {
        latestVersion: 1, number: 'AB12345678', reason: '金額更正', date: '2026-11-26', confirmed: 'yes',
    }, '2026-11-26T01:00:00Z');
    assert.equal(invoiceEverVoided(voided), true);
    assert.equal(voided.invoiceHistory[0].source, 'external-void-confirmed');
    assert.equal(invoiceState(voided), '未開票');
    assert.deepEqual(filtersOf(voided), ['未開票', '報廢過']);

    const resent = applySentRegistration(voided, 1, 'xlsx', '2026-11-26T02:00:00Z');
    const again = applyLedger(resent, 1, 'invoice', { number: 'CD12345678', method: 'manual', date: '2026-11-26' }, 'now');
    const collected = applyLedger(again, 1, 'collection', { receivedAmount: '105', remark: '重開後入帳' }, 'now');
    assert.deepEqual(filtersOf(collected).sort(), ['已收款', '報廢過'].sort());
    assert.equal(collected.collectionRecord.remark, '重開後入帳');
    assert.equal(collected.invoiceHistory.length, 1);
});

test('汎宇作廢只留 invoiceHistory，或只留版本 voidedAt，都算報廢過', async () => {
    const open = await invoiced();
    const fromApi = {
        ...open,
        invoiceStatus: 'ready',
        invoiceRecord: null,
        invoiceNumber: null,
        invoicedVersion: null,
        invoiceHistory: [{ number: 'AB12345678', date: '2026-11-25', reason: '開錯', at: '2026-11-26T01:00:00Z', provider: 'universalec' }],
    };
    assert.equal(invoiceState(fromApi), '未開票');
    assert.deepEqual(filtersOf(fromApi), ['未開票', '報廢過']);

    const fromVersion = {
        ...open,
        invoiceHistory: [],
        versions: open.versions.map(version => ({ ...version, voidedAt: '2026-11-26T01:00:00Z' })),
    };
    assert.equal(invoiceEverVoided(fromVersion), true);
    assert.equal(matchesLedgerFilter(fromVersion, '報廢過'), true);
    assert.equal(matchesLedgerFilter({ invoiceHistory: [{}] }, '報廢過'), false);
});

test('備註只在入帳儲存時寫入，超過 300 字拒絕，作廢不會清掉', async () => {
    const open = await invoiced();
    assert.throws(() => applyLedger(open, 1, 'collection', { remark: '備'.repeat(301) }, 'now'), /300/);
    assert.equal(open.collectionRecord, undefined);
    const saved = applyLedger(open, 1, 'collection', { remark: '下月對帳', bank: '合作金庫' }, 'now');
    assert.equal(saved.collectionRecord.remark, '下月對帳');
    assert.equal(saved.collectionRecord.bank, '合作金庫');
    const kept = applyLedger(saved, 1, 'collection', { bank: '台灣銀行' }, 'now');
    assert.equal(kept.collectionRecord.remark, '下月對帳');
    const voided = applyLedger(saved, 1, 'voidInvoice', {
        latestVersion: 1, number: 'AB12345678', reason: '重開', date: '2026-11-26', confirmed: 'yes',
    }, 'now');
    assert.equal(voided.collectionRecord.remark, '下月對帳');
});

test('匯出欄位與固定欄寬會寫進 xlsx，不含點收表', () => {
    const headers = LEDGER_EXPORT_COLUMNS.map(column => column.header);
    assert.deepEqual(headers, [
        '結帳日', '客戶', '抬頭', '開票公司', '開立發票', '發票號碼', '付款',
        '未稅', '稅金', '含稅', '入帳日', '入帳金額', '到期日', '票號', '銀行', '分行', '備註',
    ]);
    assert.equal(headers.includes('備註'), true);
    assert.equal(headers.at(-1), '備註');
    assert.deepEqual(LEDGER_EXPORT_COLUMNS.map(column => column.wch), [
        10, 16, 36, 16, 12, 14, 10, 14, 12, 14, 12, 14, 12, 16, 18, 16, 36,
    ]);
    const record = {
        settlement: '25號',
        customer: '富野',
        title: '富野大飯店',
        issuer: '百麒國際',
        invoiceState: '已開票',
        invoiceNumber: 'AB12345678',
        payment: '匯款',
        net: 100,
        tax: 5,
        gross: 105,
        receivedDate: '2026-11-28',
        receivedAmount: 105,
        dueDate: '',
        chequeNumber: 'CH-100',
        bank: '台灣銀行',
        branch: '高雄分行',
        remark: '已入帳',
        logisticsTicket: '點收表不該出現',
        receiptBank: '點收銀行',
    };
    const matrix = ledgerExportMatrix([record]);
    assert.deepEqual(matrix[0], headers);
    assert.equal(matrix[1][headers.indexOf('備註')], '已入帳');
    assert.equal(matrix[1][headers.indexOf('票號')], 'CH-100');
    assert.equal(matrix[1][headers.indexOf('銀行')], '台灣銀行');
    assert.equal(matrix[1][headers.indexOf('分行')], '高雄分行');
    assert.equal(JSON.stringify(matrix).includes('點收'), false);

    const book = buildLedgerWorkbook(XLSX, [record]);
    const sheet = book.Sheets['貨款登記'];
    assert.deepEqual(sheet['!cols'].map(column => column.wch), LEDGER_EXPORT_COLUMNS.map(column => column.wch));
    const bytes = XLSX.write(book, { bookType: 'xlsx', type: 'buffer' });
    const xml = worksheetXml(bytes);
    const written = [...xml.matchAll(/<col min="(\d+)" max="\1" width="([0-9.]+)" customWidth="1"\/>/g)];
    assert.equal(written.length, LEDGER_EXPORT_COLUMNS.length);
    written.forEach((match, index) => {
        assert.equal(Number(match[1]), index + 1);
        assert.ok(Math.abs(Number(match[2]) - (LEDGER_EXPORT_COLUMNS[index].wch + 0.83203125)) < 0.001);
    });
    const read = XLSX.read(bytes, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json(read.Sheets['貨款登記']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]['備註'], '已入帳');
    assert.equal(rows[0]['票號'], 'CH-100');
    assert.equal(Object.keys(rows[0]).includes('點收'), false);
});

test('貨款登記畫面使用新篩選、已收款底色、備註與匯出，不另開監聽', () => {
    const ui = readFileSync(new URL('../receivables-ui.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../receivables.html', import.meta.url), 'utf8');
    const css = readFileSync(new URL('../receivables.css', import.meta.url), 'utf8');
    assert.match(ui, /<option value="">全部<\/option><option>未開票<\/option><option>報廢過<\/option><option>未收款<\/option><option>已收款<\/option>/);
    assert.doesNotMatch(ui, /<option>待重寄<\/option>|<option>開票後有變<\/option>/);
    assert.match(ui, /匯出 Excel/);
    assert.match(ui, /buildLedgerWorkbook/);
    assert.match(ui, /matchesLedgerFilter/);
    assert.match(ui, /paymentRegistered/);
    assert.match(ui, /ledger-paid/);
    assert.match(ui, /field\('remark'\)/);
    assert.match(ui, /'分行','備註'/);
    assert.match(ui, /colspan="14"/);
    assert.equal(ui.includes('onSnapshot'), false);
    assert.match(html, /xlsx@0\.18\.5\/dist\/xlsx\.full\.min\.js/);
    assert.match(css, /tr\.ledger-paid>td/);
    assert.match(css, /#dff3e4/);
});

function worksheetXml(bytes) {
    const entries = unzip(Buffer.from(bytes));
    const file = entries.find(entry => entry.name === 'xl/worksheets/sheet1.xml');
    assert.ok(file, 'xlsx 裡沒有工作表');
    return file.data.toString('utf8');
}

function unzip(buffer) {
    const files = [];
    let offset = 0;
    while (offset + 30 < buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
        const method = buffer.readUInt16LE(offset + 8);
        const compressed = buffer.readUInt32LE(offset + 18);
        const nameLength = buffer.readUInt16LE(offset + 26);
        const extraLength = buffer.readUInt16LE(offset + 28);
        const nameStart = offset + 30;
        const name = buffer.slice(nameStart, nameStart + nameLength).toString('utf8');
        const dataStart = nameStart + nameLength + extraLength;
        const raw = buffer.slice(dataStart, dataStart + compressed);
        const data = method === 0 ? raw : inflateRawSync(raw);
        files.push({ name, data });
        offset = dataStart + compressed;
    }
    return files;
}
