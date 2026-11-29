import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverStatementEmail } from '../lib/statement-delivery.js';
import { statementPdfBuffer } from '../lib/statement-pdf.js';

const snapshot = {
    customerKey: '承億',
    startDate: '2026-10-26',
    endDate: '2026-11-25',
    profile: { name: '承億酒店(股)公司', taxId: '90373873' },
    departments: [{
        name: '承億 房務',
        total: 1000,
        summary: [{ item: '浴巾', qty: 10, price: 20, amt: 200 }],
        records: [{ date: '2026-11-01', item: '浴巾', qty: 10, price: 20, amt: 200 }],
    }],
    totals: { rounded: 1000, afterRebate: 1000, tax: 50, managementFee: { amount: 0, percent: '' }, rebate: { amount: 0, percent: '' } },
};

test('寄信只在確認後把 PDF 交給傳輸層，檔名是飯店加民國年月', async () => {
    const pdfBytes = await statementPdfBuffer(snapshot);
    assert.equal(pdfBytes.subarray(0, 4).toString(), '%PDF');
    const sent = [];
    const result = await deliverStatementEmail({
        transport: { sendMail: message => { sent.push(message); return Promise.resolve({ messageId: 'test' }); } },
        from: 'billing@example.com',
        snapshot,
        recipients: ['front@example.com', 'account@example.com'],
        pdfBytes,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'front@example.com, account@example.com');
    assert.equal(sent[0].subject, '百麒國際 承億 115年11月 對帳單');
    assert.equal(sent[0].attachments[0].filename, '承億_11511.pdf');
    assert.equal(sent[0].attachments[0].content, pdfBytes);
    assert.equal(result.filename, '承億_11511.pdf');
});

test('沒有信箱或沒有 PDF 不會呼叫傳輸層', async () => {
    const calls = [];
    const transport = { sendMail: () => { calls.push('sent'); return Promise.resolve(); } };
    await assert.rejects(
        () => deliverStatementEmail({ transport, from: 'billing@example.com', snapshot, recipients: [], pdfBytes: Buffer.from('%PDF') }),
        /不能寄出/,
    );
    await assert.rejects(
        () => deliverStatementEmail({ transport, from: 'billing@example.com', snapshot, recipients: ['a@example.com'], pdfBytes: Buffer.alloc(0) }),
        /沒有寄出/,
    );
    assert.equal(calls.length, 0);
});
