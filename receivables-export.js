// 貨款登記匯出。欄位只來自這一頁已載入的 statement_cases。
// 票號、銀行、分行是貨款登記自己的 collectionRecord，不是點收表。

export const LEDGER_EXPORT_COLUMNS = Object.freeze([
    Object.freeze({ header: '結帳日', key: 'settlement', wch: 10 }),
    Object.freeze({ header: '客戶', key: 'customer', wch: 16 }),
    Object.freeze({ header: '抬頭', key: 'title', wch: 36 }),
    Object.freeze({ header: '開票公司', key: 'issuer', wch: 16 }),
    Object.freeze({ header: '開立發票', key: 'invoiceState', wch: 12 }),
    Object.freeze({ header: '發票號碼', key: 'invoiceNumber', wch: 14 }),
    Object.freeze({ header: '付款', key: 'payment', wch: 10 }),
    Object.freeze({ header: '未稅', key: 'net', wch: 14 }),
    Object.freeze({ header: '稅金', key: 'tax', wch: 12 }),
    Object.freeze({ header: '含稅', key: 'gross', wch: 14 }),
    Object.freeze({ header: '入帳日', key: 'receivedDate', wch: 12 }),
    Object.freeze({ header: '入帳金額', key: 'receivedAmount', wch: 14 }),
    Object.freeze({ header: '到期日', key: 'dueDate', wch: 12 }),
    Object.freeze({ header: '票號', key: 'chequeNumber', wch: 16 }),
    Object.freeze({ header: '銀行', key: 'bank', wch: 18 }),
    Object.freeze({ header: '分行', key: 'branch', wch: 16 }),
    Object.freeze({ header: '備註', key: 'remark', wch: 36 }),
]);

export function ledgerExportMatrix(records) {
    const body = (records || []).map(record => LEDGER_EXPORT_COLUMNS.map(column => {
        const value = record?.[column.key];
        return value == null ? '' : value;
    }));
    return [LEDGER_EXPORT_COLUMNS.map(column => column.header), ...body];
}

export function buildLedgerWorkbook(XLSX, records) {
    if (!XLSX?.utils?.aoa_to_sheet || !XLSX.utils.book_new || !XLSX.utils.book_append_sheet) {
        throw Error('Excel 元件尚未載入，請重新整理後再匯出。');
    }
    const matrix = ledgerExportMatrix(records);
    const sheet = XLSX.utils.aoa_to_sheet(matrix);
    sheet['!cols'] = LEDGER_EXPORT_COLUMNS.map(column => ({ wch: column.wch }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, '貨款登記');
    return book;
}
