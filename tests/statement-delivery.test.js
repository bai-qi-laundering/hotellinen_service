import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    clientNotifyEmail,
    deliveryChoiceFromClients,
    normalizeDeliveryChoice,
    statementNotifyEmails,
} from '../firebase-signature/functions/lib/einvoice-amount.js';
import { resolveSendMethod, statementMailContent } from '../firebase-signature/functions/lib/statement-delivery.js';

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

test('信件主旨可讀，附件檔名不含年月兩個字', () => {
    const mail = statementMailContent({
        customerKey: '承億',
        endDate: '2026-11-25',
        profile: { name: '承億酒店(股)公司' },
    });
    assert.equal(mail.filename, '承億_11511.pdf');
    assert.equal(mail.subject, '百麒國際 承億 115年11月 對帳單');
    assert.match(mail.text, /請查收/);
    assert.equal(mail.filename.includes('年'), false);
    assert.equal(mail.filename.includes('月'), false);
});

test('產生對帳單與結帳排程不會寄信', () => {
    const dispatch = readFileSync(new URL('../statement-dispatch.html', import.meta.url), 'utf8');
    const billing = readFileSync(new URL('../firebase-signature/functions/lib/billing-run.js', import.meta.url), 'utf8');
    const auto = readFileSync(new URL('../firebase-signature/functions/lib/auto-close.js', import.meta.url), 'utf8');
    const index = readFileSync(new URL('../firebase-signature/functions/index.js', import.meta.url), 'utf8');
    const render = dispatch.slice(dispatch.indexOf('function render()'), dispatch.indexOf('function metaRow'));
    const confirm = dispatch.slice(dispatch.indexOf('function showEmailConfirm'), dispatch.indexOf('async function sendStatementByEmail'));
    assert.match(dispatch, /傳送 · /);
    assert.match(dispatch, /對帳單信箱/);
    assert.match(dispatch, /傳送方式：Email/);
    assert.match(confirm, /收件信箱/);
    assert.doesNotMatch(confirm, /httpsCallable/);
    assert.doesNotMatch(render, /httpsCallable|sendMail/);
    assert.match(dispatch, /sendStatementEmail/);
    assert.doesNotMatch(billing, /sendStatementEmail|nodemailer|statementNotifyEmails/);
    assert.doesNotMatch(auto, /sendStatementEmail|nodemailer|statementNotifyEmails/);
    const schedule = index.slice(index.indexOf('export const autoStatementOnBillingDay'), index.indexOf('function staffEmail'));
    assert.doesNotMatch(schedule, /sendStatementEmail|nodemailer/);
    const issue = index.slice(index.indexOf('export const issueStatementInvoice'), index.indexOf('export const voidStatementInvoice'));
    assert.match(issue, /clientNotifyEmail/);
    assert.doesNotMatch(issue, /statementNotifyEmails/);
    const mailer = index.slice(index.indexOf('export const sendStatementEmail'), index.indexOf('export const testEInvoiceConnection'));
    assert.match(mailer, /statementNotifyEmails/);
    assert.doesNotMatch(mailer, /clientNotifyEmail/);
});
