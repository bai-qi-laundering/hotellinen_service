// 對帳單 Excel（.xlsx）工作簿產生器。與送件中心下載／傳 LINE 共用同一套 buildStatementWorkbook。
import XLSXStyle from 'xlsx-js-style';
import { buildStatementWorkbook, canonicalStatement } from './statement-case.js';

const XLSX = XLSXStyle?.default || XLSXStyle;

export function statementXlsxBuffer(snapshot, template = []) {
    const content = canonicalStatement(snapshot);
    if (!content.customerKey || !content.startDate || !content.endDate || !content.departments.length) {
        throw new Error('找不到這份對帳單的完整明細，無法產生 Excel 對帳單檔案，這封沒有寄出。');
    }
    const workbook = buildStatementWorkbook(XLSX, content, Array.isArray(template) ? template : []);
    const raw = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' });
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    if (!bytes.length || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
        throw new Error('對帳單 Excel 檔案沒有產生，這封沒有寄出。');
    }
    return bytes;
}
