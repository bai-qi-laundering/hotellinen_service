// 開票公司只讀客戶資料表「開票公司」。空白就是百麒國際電子發票。
// 認不得的文字不猜，前後端都擋下。百麒、百富、日聖是手開，不能向汎宇開立。
import './flower-branch.js';
import { clientProfileAliases } from './logistics-items.js';

function compact(value) {
    return String(value ?? '').normalize('NFKC').replace(/[\s\u3000\-－–—_＋+／/()（）]/g, '').replace(/ㄧ/g, '一').toLowerCase();
}

function foldedNames(name) {
    const text = String(name || '').trim();
    if (!text) return [];
    const names = [text];
    const parent = globalThis.FlowerBranch?.statementParent?.(text);
    if (parent && compact(parent) !== compact(text)) names.push(parent);
    return names;
}

export function parseIssuerLabel(value) {
    const text = compact(value);
    if (!text) return '';
    if (['百麒國際', '百麒國際電子', '電子發票', '電子'].includes(text)) return '百麒國際';
    if (['百麒', '百麒手開'].includes(text)) return '百麒';
    if (['百富', '百富手開'].includes(text)) return '百富';
    if (['日聖', '日聖手開'].includes(text)) return '日聖';
    return '';
}

function addName(names, value) {
    const text = String(value || '').trim();
    if (!text || names.some(existing => compact(existing) === compact(text))) return;
    names.push(text);
}

// 餐廳、部門列在前，母飯店在後。
function sheetNameOrder(customerKey) {
    const names = [];
    for (const name of clientProfileAliases(customerKey)) addName(names, name);
    addName(names, customerKey);
    for (const name of foldedNames(customerKey)) addName(names, name);
    return names;
}

function readSheetIssuer(rows, customerKey) {
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0])) return { kind: 'blank' };
    const titles = rows[0].map(cell => compact(cell));
    const issuerIdx = titles.findIndex(title => title === '開票公司' || title === '發票公司');
    if (issuerIdx < 0) return { kind: 'blank' };
    const nameIdx = titles.findIndex(title => title === '飯店名稱');
    const nameCol = nameIdx >= 0 ? nameIdx : 0;
    for (const name of sheetNameOrder(customerKey)) {
        const wanted = compact(name);
        const row = rows.slice(1).find(item => Array.isArray(item) && compact(item[nameCol]) === wanted);
        if (!row) continue;
        const raw = String(row[issuerIdx] ?? '').replace(/\u3000/g, ' ').trim();
        if (!raw) continue;
        const issuer = parseIssuerLabel(raw);
        if (!issuer) return { kind: 'unknown', raw };
        return { kind: 'value', issuer };
    }
    return { kind: 'blank' };
}

function describe(issuer, source) {
    const manual = issuer === '百麒' || issuer === '百富' || issuer === '日聖';
    return {
        issuer: manual ? issuer : '百麒國際',
        method: manual ? 'manual' : 'electronic',
        label: manual ? '手開發票' : '電子發票',
        companyLabel: manual ? `${issuer}（手開）` : '百麒國際（電子發票）',
        canonicalName: '',
        source,
    };
}

export function resolveInvoiceIssuer(customerKey, { rows = null } = {}) {
    const sheet = readSheetIssuer(rows, customerKey);
    if (sheet.kind === 'unknown') {
        return {
            issuer: '',
            method: 'blocked',
            label: '無法開立',
            companyLabel: '',
            canonicalName: '',
            source: 'sheet-unknown',
            error: `客戶資料表的開票公司「${sheet.raw}」無法辨識。請改成百麒國際、百麒、百富或日聖。這張沒有開立。`,
        };
    }
    if (sheet.kind === 'value') return describe(sheet.issuer, 'sheet');
    return describe('百麒國際', 'default');
}

export function manualInvoiceRefusal(customerKey, options) {
    const issuer = resolveInvoiceIssuer(customerKey, options);
    if (issuer.error) return issuer.error;
    if (issuer.method !== 'manual') return '';
    return `這家由${issuer.companyLabel}開立，不能向汎宇開立。請在貨款登記照三聯式填寫紙本，再登記手寫的發票號碼。`;
}
