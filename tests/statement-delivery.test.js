import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import XLSX from 'xlsx';
import XLSXStyle from 'xlsx-js-style';
import {
    clientNotifyEmail,
    deliveryChoiceFromClients,
    describeStatementContact,
    normalizeDeliveryChoice,
    statementNotifyEmails,
} from '../firebase-signature/functions/lib/einvoice-amount.js';
import { STATEMENT_XLSX_MIME, deliverStatementEmail, resolveSendMethod, statementMailContent } from '../firebase-signature/functions/lib/statement-delivery.js';
import { statementXlsxBuffer } from '../firebase-signature/functions/lib/statement-xlsx.js';
import { applySentRegistration, buildStatementWorkbook, publishSnapshot } from '../statement-case.js';
import { ledger } from '../receivables-core.js';

const StyledXLSX = XLSXStyle?.default || XLSXStyle;
const header = ['飯店名稱', '請款抬頭名稱', '統一編號', '聯絡人', '聯絡電話', '電子信箱', '付款條件', '付款方式', '出貨地址', '備註', '發票品項', '傳送方式', '對帳單信箱'];

test('傳送方式認 LINE 與 email，空白與認不得分開', () => {
    assert.equal(normalizeDeliveryChoice(' LINE '), 'line');
    assert.equal(normalizeDeliveryChoice('ＬＩＮＥ'), 'line');
    for (const value of ['email', 'Email', 'EMAIL', 'e-mail', '信箱', '郵件']) {
        assert.equal(normalizeDeliveryChoice(value), 'email', value);
    }
    assert.equal(normalizeDeliveryChoice(''), '');
    assert.equal(normalizeDeliveryChoice('傳真'), 'invalid');
    const rows = [
        header,
        ['承億', '', '', '', '', 'invoice@example.com', '', '', '', '', '', 'Email', ''],
        ['花季', '', '', '', '', '', '', '', '', '', '', 'LINE', ''],
        ['洲際', '', '', '', '', '', '', '', '', '', '', '', ''],
        ['怪客戶', '', '', '', '', '', '', '', '', '', '', '傳真', ''],
    ];
    assert.equal(deliveryChoiceFromClients(rows, '承億'), 'email');
    assert.equal(deliveryChoiceFromClients(rows, '花季'), 'line');
    assert.equal(deliveryChoiceFromClients(rows, '洲際'), '');
    assert.equal(deliveryChoiceFromClients(rows, '怪客戶'), 'invalid');
    assert.equal(deliveryChoiceFromClients([['飯店名稱', '電子信箱'], ['承億', 'a@example.com']], '承億'), '');
});

test('空白傳送方式：有 LINE 收件名稱走 LINE，沒有就走 Email；表上寫了就以表為準', () => {
    assert.equal(resolveSendMethod('', true), 'line');
    assert.equal(resolveSendMethod('', false), 'email');
    assert.equal(resolveSendMethod('email', true), 'email');
    assert.equal(resolveSendMethod('line', false), 'line');
    assert.equal(resolveSendMethod('invalid', true), 'invalid');
    const rows = [
        header,
        ['驛館', '', '', '', '', 'hotel@example.com', '', '', '', '', '', 'LINE', ''],
        ['驛館 法餐', '', '', '', '', 'dining@example.com', '', '', '', '', '', '', ''],
    ];
    assert.equal(deliveryChoiceFromClients(rows, '驛館-餐廳'), '');
    assert.equal(resolveSendMethod(deliveryChoiceFromClients(rows, '驛館-餐廳'), false), 'email');
    assert.equal(resolveSendMethod(deliveryChoiceFromClients(rows, '驛館'), true), 'line');
});

test('對帳單信箱優先，空白才用電子信箱；發票通知仍只讀電子信箱', () => {
    const rows = [
        header,
        ['驛館', '', '', '', '', 'hotel@example.com', '', '', '', '', '', '', 'hotel-statement@example.com'],
        ['驛館 法餐', '', '', '', '', 'dining@example.com; chef@example.com', '', '', '', '', '', '', 'dining-statement@example.com'],
    ];
    assert.deepEqual(statementNotifyEmails(rows, '驛館-餐廳'), ['dining-statement@example.com']);
    assert.equal(clientNotifyEmail(rows, '驛館-餐廳'), 'dining@example.com; chef@example.com');
    const fallback = [
        header,
        ['驛館', '', '', '', '', 'hotel@example.com', '', '', '', '', '', '', 'hotel-statement@example.com'],
        ['驛館 法餐', '', '', '', '', 'dining@example.com', '', '', '', '', '', '', ''],
    ];
    assert.deepEqual(statementNotifyEmails(fallback, '驛館-餐廳'), ['dining@example.com']);
    const parentMailbox = [
        header,
        ['驛館', '', '', '', '', 'hotel@example.com', '', '', '', '', '', '', 'hotel-statement@example.com'],
        ['驛館 法餐', '', '', '', '', '', '', '', '', '', '', '', ''],
    ];
    assert.deepEqual(statementNotifyEmails(parentMailbox, '驛館-餐廳'), ['hotel-statement@example.com']);
    assert.deepEqual(statementNotifyEmails([
        ['飯店名稱', '電子信箱'],
        ['承億', 'a@example.com；b@example.com'],
    ], '承億'), ['a@example.com', 'b@example.com']);
});

test('合併戶帳單名稱是良西+良一，試算表改成良一+良西仍讀得到傳送方式與信箱', () => {
    const rows = [
        header,
        ['良站前', '長揚建設股份有限公司', '27696636', '', '', 'service1@watermarkhotel.com.tw', '', '', '', '', '', 'Line', ''],
        ['良一+良西', '碧港良居商旅股份有限公司', 53589534, '', '', 'liang@example.com', '', '', '', '', '', 'email', ''],
        ['', '碧港良居商旅股份有限公司', 53589534, '', '', '', '', '', '', '', '', 'Line', ''],
    ];
    for (const key of ['良西+良一', '良一+良西', '良一', '良西', '良一良西']) {
        assert.equal(deliveryChoiceFromClients(rows, key), 'email', key);
        assert.deepEqual(statementNotifyEmails(rows, key), ['liang@example.com'], key);
        assert.equal(clientNotifyEmail(rows, key), 'liang@example.com', key);
    }
    const statementMailbox = [
        header,
        ['良一＋良西', '碧港良居商旅股份有限公司', '53589534', '', '', 'invoice@example.com', '', '', '', '', '', 'Email', 'statement@example.com'],
    ];
    assert.deepEqual(statementNotifyEmails(statementMailbox, '良西+良一'), ['statement@example.com']);
    const twoRows = [
        header,
        ['良西', '碧港良居商旅股份有限公司', '53589534', '', '', 'west@example.com', '', '', '', '', '', 'Email', ''],
        ['良一', '碧港良居商旅股份有限公司', '53589534', '', '', 'east@example.com', '', '', '', '', '', 'Email', ''],
    ];
    assert.equal(deliveryChoiceFromClients(twoRows, '良西+良一'), 'email');
    assert.deepEqual(statementNotifyEmails(twoRows, '良西+良一'), ['west@example.com']);
});

test('合併戶改成不相干的飯店名稱時，仍可用唯一統編對上；對不到就說明原因', () => {
    const renamed = [
        header,
        ['碧港良居', '碧港良居商旅股份有限公司', '53589534', '', '', 'liang@example.com', '', '', '', '', '', 'Email', ''],
    ];
    assert.deepEqual(statementNotifyEmails(renamed, '良西+良一'), ['liang@example.com']);
    assert.equal(clientNotifyEmail(renamed, '良西+良一', { taxId: '53589534' }), 'liang@example.com');
    const missing = describeStatementContact([
        header,
        ['承億', '承億酒店', '90373873', '', '', 'a@example.com', '', '', '', '', '', 'Email', ''],
    ], '良西+良一', { taxId: '53589534' });
    assert.equal(missing.matched, false);
    assert.match(missing.hint, /對不到這張帳單的客戶列/);
    assert.match(missing.hint, /良西\+良一/);
    const blankMail = describeStatementContact([
        header,
        ['良一+良西', '碧港良居商旅股份有限公司', '53589534', '', '', '', '', '', '', '', '', 'Email', ''],
    ], '良西+良一');
    assert.equal(blankMail.matched, true);
    assert.equal(blankMail.matchedName, '良一+良西');
    assert.match(blankMail.hint, /對帳單信箱/);
    assert.match(blankMail.hint, /電子信箱/);
});

test('合併戶對帳單登記寄出後會進入貨款登記', async () => {
    const snapshot = {
        customerKey: '良西+良一',
        startDate: '2026-10-26',
        endDate: '2026-11-25',
        profile: { name: '碧港良居商旅股份有限公司', taxId: '53589534' },
        departments: [{ name: '良西 房務', total: 100, summary: [], records: [] }],
        totals: { afterRebate: 100, tax: 5 },
    };
    const { doc } = await publishSnapshot(null, snapshot, '2026-11-25');
    assert.equal(ledger(doc), null);
    const sent = applySentRegistration(doc, 1, 'xlsx', '2026-11-26');
    assert.equal(ledger(sent).amount, 105);
    assert.equal(ledger(sent).snapshot.customerKey, '良西+良一');
});

test('信件主旨可讀，附件為 .xlsx 對帳單檔案且檔名不含年月兩個字', () => {
    const mail = statementMailContent({
        customerKey: '承億',
        endDate: '2026-11-25',
        profile: { name: '承億酒店(股)公司' },
    });
    assert.equal(mail.filename, '承億_11511.xlsx');
    assert.equal(mail.contentType, STATEMENT_XLSX_MIME);
    assert.equal(mail.subject, '百麒國際 承億 115年11月 對帳單');
    assert.match(mail.text, /對帳單 Excel 檔案（承億_11511\.xlsx）/);
    assert.match(mail.text, /請查收/);
    assert.doesNotMatch(mail.text, /PDF/i);
    assert.equal(mail.filename.includes('年'), false);
    assert.equal(mail.filename.includes('月'), false);
});

test('Email 寄出的 Excel 附件與送件中心下載／傳 LINE 的工作簿完全一致，含框線、中文與數字', async () => {
    const snapshot = {
        customerKey: '承億',
        startDate: '2026-10-26',
        endDate: '2026-11-25',
        profile: { name: '承億酒店(股)公司', taxId: '90373873' },
        departments: [{
            name: '承億 房務',
            total: 2000,
            summary: [
                { item: '大浴巾', qty: 25, price: 20, amt: 500 },
                { item: '雙人床單', qty: 30, price: 50, amt: 1500 },
            ],
            records: [
                { date: '2026-11-01', item: '大浴巾', qty: 25, price: 20, amt: 500, docId: 'r1' },
                { date: '2026-11-02', item: '雙人床單', qty: 30, price: 50, amt: 1500, docId: 'r2' },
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
    };
    const template = [
        { baseName: '承億', deptName: '房務', hotel: '承億 房務', item: '雙人床單' },
        { baseName: '承億', deptName: '房務', hotel: '承億 房務', item: '大浴巾' },
    ];
    const emailedBytes = statementXlsxBuffer(snapshot, template);
    const clientWorkbook = buildStatementWorkbook(StyledXLSX, snapshot, template);
    const clientBytes = Buffer.from(StyledXLSX.write(clientWorkbook, { bookType: 'xlsx', type: 'array' }));

    const parsedEmail = XLSX.read(emailedBytes, { type: 'buffer' });
    const parsedClient = XLSX.read(clientBytes, { type: 'buffer' });
    assert.deepEqual(parsedEmail.SheetNames, ['結算總表', '承億 房務']);
    assert.deepEqual(parsedEmail.SheetNames, parsedClient.SheetNames);
    for (const sheetName of parsedEmail.SheetNames) {
        assert.deepEqual(
            XLSX.utils.sheet_to_json(parsedEmail.Sheets[sheetName], { header: 1 }),
            XLSX.utils.sheet_to_json(parsedClient.Sheets[sheetName], { header: 1 }),
        );
    }

    const stylesXml = unzipEntry(emailedBytes, 'xl/styles.xml');
    assert.match(stylesXml, /<border><left style="thin">/);
    assert.match(stylesXml, /Noto Serif TC/);
    assert.match(stylesXml, /Georgia/);

    const sent = [];
    await deliverStatementEmail({
        transport: { sendMail: msg => { sent.push(msg); return Promise.resolve({ messageId: 'ok' }); } },
        from: 'billing@example.com',
        snapshot,
        recipients: ['client@example.com'],
        xlsxBytes: emailedBytes,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].attachments[0].filename, '承億_11511.xlsx');
    assert.equal(sent[0].attachments[0].contentType, STATEMENT_XLSX_MIME);
});

test('產生對帳單與結帳排程不會寄信，且寄信走 Excel 附件而非 PDF', () => {
    const dispatch = readFileSync(new URL('../statement-dispatch.html', import.meta.url), 'utf8');
    const billing = readFileSync(new URL('../firebase-signature/functions/lib/billing-run.js', import.meta.url), 'utf8');
    const auto = readFileSync(new URL('../firebase-signature/functions/lib/auto-close.js', import.meta.url), 'utf8');
    const index = readFileSync(new URL('../firebase-signature/functions/index.js', import.meta.url), 'utf8');
    const render = dispatch.slice(dispatch.indexOf('function render()'), dispatch.indexOf('function metaRow'));
    const confirm = dispatch.slice(dispatch.indexOf('function showEmailConfirm'), dispatch.indexOf('async function sendStatementByEmail'));
    const sendEmailFn = dispatch.slice(dispatch.indexOf('async function sendStatementByEmail'), dispatch.indexOf('async function prepareAndContinue'));
    assert.match(dispatch, /傳送 · /);
    assert.match(dispatch, /對帳單信箱/);
    assert.match(dispatch, /傳送方式：Email/);
    assert.match(dispatch, /describeStatementContact/);
    assert.match(dispatch, /客戶資料列/);
    assert.match(dispatch, /contact\.hint/);
    assert.match(confirm, /收件信箱/);
    assert.match(confirm, /Excel 對帳單/);
    assert.doesNotMatch(confirm, /httpsCallable/);
    assert.doesNotMatch(render, /httpsCallable|sendMail/);
    assert.match(dispatch, /sendStatementEmail/);
    assert.match(sendEmailFn, /repo\.register\(selected\.id,\s*expectedVersion,\s*'xlsx'/);
    assert.doesNotMatch(sendEmailFn, /'pdf'/);
    assert.doesNotMatch(billing, /sendStatementEmail|nodemailer|statementNotifyEmails/);
    assert.doesNotMatch(auto, /sendStatementEmail|nodemailer|statementNotifyEmails/);
    const schedule = index.slice(index.indexOf('export const autoStatementOnBillingDay'), index.indexOf('function staffEmail'));
    assert.doesNotMatch(schedule, /sendStatementEmail|nodemailer/);
    const issue = index.slice(index.indexOf('export const issueStatementInvoice'), index.indexOf('export const voidStatementInvoice'));
    assert.match(issue, /clientNotifyEmail/);
    assert.doesNotMatch(issue, /statementNotifyEmails/);
    const mailer = index.slice(index.indexOf('export const sendStatementEmail'), index.indexOf('export const testEInvoiceConnection'));
    assert.match(mailer, /statementNotifyEmails/);
    assert.match(mailer, /statementXlsxBuffer/);
    assert.doesNotMatch(mailer, /statementPdfBuffer/);
    assert.doesNotMatch(mailer, /clientNotifyEmail/);
});

function unzipEntry(buffer, targetName) {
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
        if (name === targetName) {
            return (method === 0 ? raw : inflateRawSync(raw)).toString('utf8');
        }
        offset = dataStart + compressed;
    }
    throw new Error(`找不到壓縮項目 ${targetName}`);
}
