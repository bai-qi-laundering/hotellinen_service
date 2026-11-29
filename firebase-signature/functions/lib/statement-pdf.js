// 對帳單 PDF。字型是 Droid Sans Fallback（Apache-2.0），只為了畫中文，不拿來做別的。
import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { buildStatementTables } from './statement-case.js';

const fontBytes = readFileSync(new URL('../assets/DroidSansFallback.ttf', import.meta.url));

function writeRows(doc, rows) {
    for (const row of rows || []) {
        if (doc.y > 760) doc.addPage();
        const cells = Array.isArray(row) ? row : [];
        const line = cells.map(cell => (cell == null ? '' : String(cell))).filter(cell => cell !== '').join('    ');
        if (!line) {
            doc.moveDown(0.35);
            continue;
        }
        doc.fontSize(11).text(line, { width: 500 });
    }
}

export function statementPdfBuffer(snapshot) {
    const tables = buildStatementTables(snapshot, []);
    return new Promise((resolve, reject) => {
        const doc = new PDFDocument({ size: 'A4', margin: 48 });
        const chunks = [];
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
        doc.font(fontBytes);
        doc.fontSize(16).text('百麒國際股份有限公司', { align: 'center' });
        doc.moveDown(0.4);
        writeRows(doc, tables.totalRows);
        for (const sheet of tables.sheets || []) {
            doc.addPage();
            doc.fontSize(14).text(String(sheet.name || '明細'));
            doc.moveDown(0.3);
            writeRows(doc, sheet.rows);
        }
        doc.end();
    });
}
