import test from 'node:test';
import assert from 'node:assert/strict';
import XLSXStyle from 'xlsx-js-style';
import { STATEMENT_XLSX_MIME, deliverStatementEmail } from '../lib/statement-delivery.js';
import { statementXlsxBuffer } from '../lib/statement-xlsx.js';

const XLSX = XLSXStyle?.default || XLSXStyle;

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

test('寄信只在確認後把完整 Excel 對帳單（.xlsx）交給傳輸層，檔名是飯店加民國年月', async () => {
    const xlsxBytes = statementXlsxBuffer(snapshot);
    assert.equal(xlsxBytes.subarray(0, 2).toString(), 'PK');
    const workbook = XLSX.read(xlsxBytes, { type: 'buffer', cellStyles: true });
    assert.deepEqual(workbook.SheetNames, ['結算總表', '承億 房務']);

    const totalRows = XLSX.utils.sheet_to_json(workbook.Sheets['結算總表'], { header: 1 });
    assert.equal(totalRows[0][0], '百麒國際股份有限公司｜客戶對帳總表');
    assert.equal(totalRows[1][1], '承億酒店(股)公司');
    assert.equal(totalRows[2][1], '2026-10-26 ~ 2026-11-25');
    assert.equal(totalRows.some(row => row[1] === '含稅總金額' && row[2] === 1050), true);
    assert.equal(totalRows.some(row => row[0] === '浴巾' && row[1] === 10 && row[2] === 20 && row[3] === 200), true);

    const deptRows = XLSX.utils.sheet_to_json(workbook.Sheets['承億 房務'], { header: 1 });
    assert.equal(deptRows.some(row => row[0] === '2026-11-01' && row[1] === '浴巾' && row[2] === 10 && row[3] === 20 && row[4] === 200), true);
    assert.equal(deptRows.some(row => row[1] === '部門總量' && row[2] === 10 && row[3] === '部門小計' && row[4] === 1000), true);
    assert.ok(workbook.Sheets['結算總表'].A5?.s?.border || workbook.Sheets['結算總表'].A5?.s?.fgColor);

    const sent = [];
    const result = await deliverStatementEmail({
        transport: { sendMail: message => { sent.push(message); return Promise.resolve({ messageId: 'test' }); } },
        from: 'billing@example.com',
        snapshot,
        recipients: ['front@example.com', 'account@example.com'],
        xlsxBytes,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'front@example.com, account@example.com');
    assert.equal(sent[0].subject, '百麒國際 承億 115年11月 對帳單');
    assert.match(sent[0].text, /對帳單 Excel 檔案（承億_11511\.xlsx）/);
    assert.equal(sent[0].attachments.length, 1);
    assert.equal(sent[0].attachments[0].filename, '承億_11511.xlsx');
    assert.equal(sent[0].attachments[0].contentType, STATEMENT_XLSX_MIME);
    assert.equal(sent[0].attachments[0].content.equals(xlsxBytes), true);
    assert.equal(result.filename, '承億_11511.xlsx');
    assert.equal(result.contentType, STATEMENT_XLSX_MIME);
});

test('沒有信箱、沒有 Excel 附件、或對帳單明細缺漏時不會呼叫傳輸層，也不會退回 PDF', async () => {
    const calls = [];
    const transport = { sendMail: () => { calls.push('sent'); return Promise.resolve(); } };
    const validXlsx = statementXlsxBuffer(snapshot);

    await assert.rejects(
        () => deliverStatementEmail({ transport, from: 'billing@example.com', snapshot, recipients: [], xlsxBytes: validXlsx }),
        /不能寄出/,
    );
    await assert.rejects(
        () => deliverStatementEmail({ transport, from: 'billing@example.com', snapshot, recipients: ['a@example.com'], xlsxBytes: Buffer.alloc(0) }),
        /Excel 檔案沒有產生，這封沒有寄出/,
    );
    await assert.rejects(
        () => deliverStatementEmail({ transport, from: 'billing@example.com', snapshot, recipients: ['a@example.com'], xlsxBytes: Buffer.from('%PDF-1.4') }),
        /Excel 檔案沒有產生，這封沒有寄出/,
    );
    assert.throws(
        () => statementXlsxBuffer({ customerKey: '承億', startDate: '2026-10-26', endDate: '2026-11-25', departments: [] }),
        /找不到這份對帳單的完整明細，無法產生 Excel 對帳單檔案/,
    );
    assert.equal(calls.length, 0);
});
