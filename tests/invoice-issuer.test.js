import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { manualInvoiceRefusal, resolveInvoiceIssuer } from '../firebase-signature/functions/lib/invoice-issuer.js';
import { invoicePeriodLabel, manualReferenceHtml } from '../manual-invoice-reference.js';

const payments = readFileSync(new URL('../receivables-ui.js', import.meta.url), 'utf8');
const configJson = payments.slice(payments.indexOf('const PAYMENT_CONFIG=') + 'const PAYMENT_CONFIG='.length, payments.indexOf(';\nPAYMENT_CONFIG.push'));
const paymentRows = JSON.parse(configJson);

test('沒讀到開票公司就是百麒國際，不再用內建對照表', () => {
    for (const row of paymentRows) {
        const got = resolveInvoiceIssuer(row.name);
        assert.equal(got.issuer, '百麒國際', row.name);
        assert.equal(got.method, 'electronic', row.name);
        assert.equal(got.source, 'default', row.name);
        assert.equal(manualInvoiceRefusal(row.name), '', row.name);
    }
    assert.equal(resolveInvoiceIssuer('承億').issuer, '百麒國際');
    assert.equal(resolveInvoiceIssuer('花季Ａ館').method, 'electronic');
    assert.equal(resolveInvoiceIssuer('裕力開發有限公司').issuer, '百麒國際');
    assert.equal(resolveInvoiceIssuer('統編客戶', { taxId: '53902289' }).issuer, '百麒國際');
    assert.equal(resolveInvoiceIssuer('統編客戶', { taxId: '53902289' }).canonicalName, '');
});

test('開票公司只看客戶資料表，空白就是百麒國際', () => {
    const rows = [
        ['飯店名稱', '開票公司', '發票品項'],
        ['新餐廳', '日聖手開', '洗衣費'],
        ['空白客戶', '', '洗衣費'],
        ['承億', '百麒國際', '洗滌費'],
        ['花季', '  百　麒  ', '洗滌費'],
        ['巨蛋', '', '洗滌費'],
        ['驛館 法餐', '百麒', '餐飲'],
        ['驛館', '百麒國際', '客房'],
        ['怪客戶', '其他公司', '洗滌費'],
    ];
    assert.equal(resolveInvoiceIssuer('新餐廳', { rows }).issuer, '日聖');
    assert.equal(resolveInvoiceIssuer('新餐廳', { rows }).source, 'sheet');
    assert.equal(resolveInvoiceIssuer('空白客戶', { rows }).issuer, '百麒國際');
    assert.equal(resolveInvoiceIssuer('空白客戶', { rows }).source, 'default');
    const electronic = resolveInvoiceIssuer('承億', { rows });
    assert.equal(electronic.issuer, '百麒國際');
    assert.equal(electronic.method, 'electronic');
    assert.equal(electronic.source, 'sheet');
    assert.equal(manualInvoiceRefusal('承億', { rows }), '');
    const spaced = resolveInvoiceIssuer('花季', { rows });
    assert.equal(spaced.issuer, '百麒');
    assert.equal(spaced.method, 'manual');
    assert.match(manualInvoiceRefusal('花季', { rows }), /不能向汎宇開立/);
    const blankHotel = resolveInvoiceIssuer('巨蛋', { rows });
    assert.equal(blankHotel.issuer, '百麒國際');
    assert.equal(blankHotel.method, 'electronic');
    assert.equal(blankHotel.source, 'default');
    const restaurant = resolveInvoiceIssuer('驛館-餐廳', { rows });
    assert.equal(restaurant.issuer, '百麒');
    assert.equal(restaurant.method, 'manual');
    const parentOnly = resolveInvoiceIssuer('驛館-餐廳', {
        rows: [
            ['飯店名稱', '開票公司'],
            ['驛館 法餐', ''],
            ['驛館', '日聖'],
        ],
    });
    assert.equal(parentOnly.issuer, '日聖');
    assert.equal(parentOnly.source, 'sheet');
    const bothBlank = resolveInvoiceIssuer('驛館-餐廳', {
        rows: [
            ['飯店名稱', '開票公司'],
            ['驛館 法餐', ''],
            ['驛館', ''],
        ],
    });
    assert.equal(bothBlank.issuer, '百麒國際');
    assert.equal(bothBlank.source, 'default');
    assert.equal(resolveInvoiceIssuer('承億健身房', { rows: [['飯店名稱', '開票公司'], ['承億', '百麒']] }).issuer, '百麒');
    assert.equal(resolveInvoiceIssuer('花季Ａ館', { rows: [['飯店名稱', '開票公司'], ['花季', '百麒']] }).issuer, '百麒');
    const unknown = resolveInvoiceIssuer('怪客戶', { rows });
    assert.equal(unknown.method, 'blocked');
    assert.match(unknown.error, /無法辨識/);
    assert.match(manualInvoiceRefusal('怪客戶', { rows }), /無法辨識/);
    assert.equal(resolveInvoiceIssuer('另一家', { rows: [['飯店名稱', '開票公司'], ['另一家', '百麒（手開）']] }).issuer, '百麒');
    assert.equal(resolveInvoiceIssuer('承億', { rows: [['飯店名稱', '發票品項'], ['承億', '洗滌費']] }).issuer, '百麒國際');
    assert.equal(resolveInvoiceIssuer('承億', { rows: [['飯店名稱', '發票品項'], ['承億', '洗滌費']] }).source, 'default');
});

test('三聯式照抄單帶期別、統編八格、應稅與蓋章提醒', () => {
    assert.equal(invoicePeriodLabel('2026-11-28'), '一一五年 十一、十二 月份');
    assert.equal(invoicePeriodLabel('2026-10-31'), '一一五年 九、十 月份');
    const html = manualReferenceHtml({
        buyer: '承億酒店(股)公司',
        taxId: '90373873',
        address: '高雄市',
        date: '2026-11-28',
        item: '洗滌費',
        net: 1000,
        tax: 50,
        total: 1050,
        version: 3,
        issuer: '百麒（手開）',
    }, 'AB12345678');
    assert.match(html, /統一發票（三聯式）/);
    assert.match(html, /一一五年 十一、十二 月份/);
    assert.match(html, /買受人（必填）/);
    assert.match(html, /承億酒店\(股\)公司/);
    assert.match(html, /地址（可空白）/);
    assert.match(html, /高雄市/);
    assert.match(html, /洗滌費/);
    assert.match(html, /記得要蓋發票章唷/);
    assert.match(html, /零稅率/);
    assert.match(html, /免稅/);
    assert.match(html, /億仟佰拾萬仟佰拾元/);
    assert.match(html, /壹仟零伍拾元整/);
    assert.equal((html.match(/checked/g) || []).length, 1);
    const boxes = html.match(/class="copy-taxid">([\s\S]*?)<\/span>/);
    assert.equal((boxes[1].match(/<b>/g) || []).length, 8);
    assert.match(html, /不會向汎宇開立/);
    assert.doesNotMatch(html, /apiKey|openInvoice/);
});

test('手開登記只畫三聯式，向汎宇開立的呼叫留在電子發票分支', () => {
    assert.match(payments, /manualReferenceHtml/);
    assert.match(payments, /不會向汎宇開立/);
    assert.match(payments, /手開發票/);
    const manualAt = payments.indexOf("details.method==='manual'");
    const formAt = payments.indexOf('manualReferenceHtml(', manualAt);
    const electronicCall = payments.indexOf('issueStatementInvoice');
    assert.ok(manualAt > 0 && formAt > manualAt);
    assert.ok(electronicCall > 0);
    assert.equal(payments.slice(manualAt, formAt).includes('issueStatementInvoice'), false);
    const submit = payments.slice(payments.indexOf("$('form').onsubmit"));
    const guard = submit.indexOf("method==='electronic'");
    const callable = submit.indexOf('issueStatementInvoice');
    assert.ok(guard >= 0 && callable > guard);
    assert.equal(submit.slice(callable + 'issueStatementInvoice'.length).includes('issueStatementInvoice'), false);
});
