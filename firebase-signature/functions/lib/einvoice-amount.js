// 客戶實付是對帳單含稅總額（未稅 + 管理費 − 回饋之後再加 5% 稅）。
// 電子發票改以這個含稅整數拆回未稅與稅額，讓銷售額 + 稅額 = 總額。
import { clientProfileAliases, compactClientLabel } from './logistics-items.js';
import { combinedAccountTaxId, combinedLookupNames } from './statement-groups.js';

function num(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function statementPayable(snapshot) {
    const totals = snapshot?.totals || {};
    return num(totals.afterRebate) + num(totals.tax);
}

// 正數四捨五入到整數（.5 進位）。
export function roundHalfUp(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.round(n);
}

// 含稅總額拆 5%：稅額 = round(總額 × 5 / 105)，未稅 = 總額 − 稅額。
export function splitTaxInclusive(total) {
    const rounded = roundHalfUp(total);
    if (!Number.isInteger(rounded) || rounded < 1) {
        throw new Error('含稅金額需為 1 元以上的整數，這張沒有開立。');
    }
    const tax = Math.round((rounded * 5) / 105);
    const sales = rounded - tax;
    if (sales < 0 || sales + tax !== rounded) throw new Error('稅額拆分失敗，這張沒有開立。');
    return { total: rounded, sales, tax, rate: '0.05' };
}

export function defaultItemDescription(startDate, endDate) {
    const slash = value => String(value || '').replace(/-/g, '/');
    return `布品洗滌費 ${slash(startDate)}–${slash(endDate)}`;
}

// 財政部 MIG 4.1 品名 Description（汎宇 openInvoice 的 ProductName／Details.description）最多 500 字。
// 中英文、數字、標點各算 1 字。換行與控制字元不送。
export const ITEM_DESCRIPTION_LIMIT = 500;

export function itemDescriptionError(value) {
    const text = String(value ?? '').replace(/\u3000/g, ' ').trim();
    if (!text) return '請填品項說明。';
    if (/[\u0000-\u001F\u007F]/.test(text)) return '品項說明不可含換行或控制字元。';
    if ([...text].length > ITEM_DESCRIPTION_LIMIT) return '品項說明請在 500 字以內。中英文、數字與標點各算 1 字。';
    return '';
}

export function cleanDescription(input, snapshot) {
    const fallback = defaultItemDescription(snapshot?.startDate, snapshot?.endDate);
    const text = String(input ?? '').replace(/\u3000/g, ' ').trim() || fallback;
    const error = itemDescriptionError(text);
    if (error) throw new Error(error);
    return text;
}

function sheetCell(value) {
    return String(value ?? '').normalize('NFKC').replace(/\u3000/g, ' ').trim();
}

function sheetColumn(header, title) {
    if (!Array.isArray(header)) return -1;
    return header.findIndex(cell => sheetCell(cell) === title);
}

function clientSheetLayout(rows) {
    const header = Array.isArray(rows?.[0]) ? rows[0] : [];
    const nameCol = sheetColumn(header, '飯店名稱');
    const emailCol = sheetColumn(header, '電子信箱');
    const taxCol = sheetColumn(header, '統一編號');
    const titleCol = sheetColumn(header, '請款抬頭名稱');
    const hasHeader = nameCol >= 0 || emailCol >= 0 || sheetColumn(header, '發票品項') >= 0;
    return {
        nameCol: nameCol >= 0 ? nameCol : 0,
        emailCol: emailCol >= 0 ? emailCol : 5,
        taxCol: taxCol >= 0 ? taxCol : 2,
        titleCol: titleCol >= 0 ? titleCol : 1,
        start: hasHeader ? 1 : 0,
    };
}

function clientLookupNames(customerKey, aliases = []) {
    const names = [];
    for (const name of [...clientProfileAliases(customerKey), customerKey, ...combinedLookupNames(customerKey), ...aliases]) {
        const text = sheetCell(name);
        if (!text || names.some(existing => compactClientLabel(existing) === compactClientLabel(text))) continue;
        names.push(text);
    }
    return names;
}

function clientSheetRow(rows, layout, name) {
    const wanted = compactClientLabel(name);
    if (!wanted) return null;
    return rows.find((item, index) => index >= layout.start && Array.isArray(item) && compactClientLabel(item[layout.nameCol]) === wanted) || null;
}

function digitsTaxId(value) {
    return String(value ?? '').replace(/\.0$/, '').replace(/\D/g, '');
}

function namedClientRows(rows, layout) {
    return (rows || []).filter((item, index) => index >= layout.start && Array.isArray(item) && sheetCell(item[layout.nameCol]));
}

function lookupTaxId(customerKey, options = {}) {
    const given = digitsTaxId(options?.taxId);
    if (/^\d{8}$/.test(given)) return given;
    return combinedAccountTaxId(customerKey);
}

function rowsMatchingTaxId(rows, layout, taxId) {
    if (!/^\d{8}$/.test(taxId)) return [];
    return namedClientRows(rows, layout).filter(item => digitsTaxId(item[layout.taxCol]) === taxId);
}

function combinedSignature(value) {
    const names = combinedLookupNames(value);
    if (!names.length) return '';
    return names.map(name => compactClientLabel(name).replace(/[+＋]/g, '')).sort().join('|');
}

function clientSheetRowByCombinedName(rows, layout, customerKey) {
    const wanted = combinedLookupNames(customerKey);
    if (!wanted.length) return null;
    const compactWanted = new Set(wanted.map(name => compactClientLabel(name)));
    const strippedWanted = new Set(wanted.map(name => compactClientLabel(name).replace(/[+＋]/g, '')));
    return namedClientRows(rows, layout).find(item => {
        const label = compactClientLabel(item[layout.nameCol]);
        return compactWanted.has(label) || strippedWanted.has(label.replace(/[+＋]/g, ''));
    }) || null;
}

function clientSheetRowByTaxId(rows, layout, customerKey, options = {}) {
    const taxId = lookupTaxId(customerKey, options);
    const hits = rowsMatchingTaxId(rows, layout, taxId);
    if (hits.length === 1) return hits[0];
    if (hits.length < 2) return null;
    const title = sheetCell(options?.title);
    if (title) {
        const titled = hits.filter(item => sheetCell(item[layout.titleCol]) === title);
        if (titled.length === 1) return titled[0];
    }
    const signature = combinedSignature(customerKey);
    if (!signature) return null;
    const named = hits.filter(item => combinedSignature(item[layout.nameCol]) === signature);
    return named.length === 1 ? named[0] : null;
}

function findClientSheetRow(rows, layout, customerKey, options = {}) {
    for (const name of orderedClientNames(customerKey, options.aliases)) {
        const row = clientSheetRow(rows, layout, name);
        if (row) return { row, matchedName: sheetCell(row[layout.nameCol]), via: 'name' };
    }
    const combined = clientSheetRowByCombinedName(rows, layout, customerKey);
    if (combined) return { row: combined, matchedName: sheetCell(combined[layout.nameCol]), via: 'combined-name' };
    const taxed = clientSheetRowByTaxId(rows, layout, customerKey, options);
    if (taxed) return { row: taxed, matchedName: sheetCell(taxed[layout.nameCol]), via: 'tax-id' };
    return { row: null, matchedName: '', via: '' };
}

function lookupOptions(customerKey, aliasesOrOptions, maybeOptions) {
    if (Array.isArray(aliasesOrOptions)) return { aliases: aliasesOrOptions, ...(maybeOptions || {}) };
    if (aliasesOrOptions && typeof aliasesOrOptions === 'object') return aliasesOrOptions;
    return maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {};
}

// 客戶資料表第一列的「發票品項」。用標題找欄，不看欄序。沒有這欄或這格空白就回空字串。
export function invoiceItemFromClients(rows, customerKey, aliases = [], options = {}) {
    if (!Array.isArray(rows) || !rows.length) return '';
    const itemCol = sheetColumn(rows[0], '發票品項');
    if (itemCol < 0) return '';
    const layout = clientSheetLayout(rows);
    const lookup = lookupOptions(customerKey, aliases, options);
    const restaurantBill = compactClientLabel(customerKey) !== '驛館' && clientProfileAliases(customerKey).some(name => compactClientLabel(name) === '驛館');
    for (const name of clientLookupNames(customerKey, lookup.aliases || [])) {
        const row = clientSheetRow(rows, layout, name);
        if (!row) continue;
        const value = sheetCell(row[itemCol]);
        const parentRow = restaurantBill && compactClientLabel(name) === '驛館';
        if (parentRow && !value) continue;
        if (value || !parentRow) return value;
    }
    const found = findClientSheetRow(rows, layout, customerKey, lookup);
    return found.row ? sheetCell(found.row[itemCol]) : '';
}

// 有「發票品項」就用那一格；沒有這欄或空白才用自動說明。不合規格時留下錯誤，不改回自動說明。
export function resolveItemDescription(snapshot, rows, aliases = []) {
    const custom = invoiceItemFromClients(rows, snapshot?.customerKey, aliases, {
        taxId: snapshot?.profile?.taxId,
        title: snapshot?.profile?.name,
    });
    const text = custom || defaultItemDescription(snapshot?.startDate, snapshot?.endDate);
    return { text, error: itemDescriptionError(text) };
}

// 百麒只開 B2B。買方必須是 8 碼統編；空白、10 個 0 或其他長度都不開立。
export const MISSING_TAX_ID_MESSAGE = '這位客戶沒有 8 碼統編，不能開立發票。請先到結帳系統補上統編。';

export function missingTaxIdMessage(profile) {
    const digits = String(profile?.taxId || '').replace(/\D/g, '');
    return /^\d{8}$/.test(digits) ? '' : MISSING_TAX_ID_MESSAGE;
}

export function buyerFromProfile(profile) {
    const name = String(profile?.name || '').trim();
    const digits = String(profile?.taxId || '').replace(/\D/g, '');
    if (!name) throw new Error('沒有發票抬頭，請先到結帳系統填好再開發票。');
    if (/^0+$/.test(name)) throw new Error('買方名稱不可為 0。請先到結帳系統改抬頭。');
    if (name.length > 60) throw new Error('發票抬頭請在 60 字以內。請先到結帳系統改。');
    if (!/^\d{8}$/.test(digits)) throw new Error(MISSING_TAX_ID_MESSAGE);
    const email = String(profile?.email || '').trim();
    return { kind: 'b2b', taxId: digits, name, ...(email ? { email } : {}) };
}

export function clientNotifyEmail(rows, customerKey, options = {}) {
    const want = String(customerKey || '').trim();
    if (!want || !Array.isArray(rows)) return '';
    const layout = clientSheetLayout(rows);
    const ordered = orderedClientNames(want);
    for (const name of ordered) {
        const row = clientSheetRow(rows, layout, name);
        const email = row ? String(row[layout.emailCol] ?? '').trim() : '';
        if (email) return email;
    }
    const found = findClientSheetRow(rows, layout, want, options);
    return found.row ? String(found.row[layout.emailCol] ?? '').trim() : '';
}

function orderedClientNames(customerKey, aliases = []) {
    const want = String(customerKey || '').trim();
    const restaurantBill = compactClientLabel(want) !== '驛館' && clientProfileAliases(want).some(name => compactClientLabel(name) === '驛館');
    const names = clientLookupNames(want, aliases);
    return restaurantBill
        ? [...names.filter(name => compactClientLabel(name) !== '驛館'), ...names.filter(name => compactClientLabel(name) === '驛館')]
        : names;
}

export function splitEmailList(value) {
    const seen = new Set();
    const list = [];
    for (const part of String(value ?? '').split(/[;；]/)) {
        const email = part.trim();
        const key = email.toLowerCase();
        if (!email || seen.has(key)) continue;
        seen.add(key);
        list.push(email);
    }
    return list;
}

// LINE、email、Email、EMAIL、信箱、郵件。空白是未指定。其他文字不猜。
export function normalizeDeliveryChoice(value) {
    const text = String(value ?? '').normalize('NFKC').replace(/[\s\u3000]/g, '').toLowerCase();
    if (!text) return '';
    if (text === 'line') return 'line';
    if (text === 'email' || text === 'e-mail' || text === '信箱' || text === '郵件') return 'email';
    return 'invalid';
}

// 客戶資料表「傳送方式」。用標題找欄。餐廳列存在就用那一格，空白也算（不再改讀母飯店）。
export function deliveryChoiceFromClients(rows, customerKey, options = {}) {
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0])) return '';
    const column = sheetColumn(rows[0], '傳送方式');
    if (column < 0) return '';
    const layout = clientSheetLayout(rows);
    for (const name of orderedClientNames(customerKey)) {
        const row = clientSheetRow(rows, layout, name);
        if (!row) continue;
        return normalizeDeliveryChoice(row[column]);
    }
    const found = findClientSheetRow(rows, layout, customerKey, options);
    return found.row ? normalizeDeliveryChoice(found.row[column]) : '';
}

// 對帳單寄到「對帳單信箱」；那一格空白才用同一列的「電子信箱」。餐廳列優先，沒有才用母飯店。
// 發票通知仍只走 clientNotifyEmail，不讀這一欄。
function emailsFromClientRow(row, layout, statementCol) {
    if (!row) return [];
    if (statementCol >= 0) {
        const statementEmails = splitEmailList(row[statementCol]);
        if (statementEmails.length) return statementEmails;
    }
    return splitEmailList(row[layout.emailCol]);
}

export function statementNotifyEmails(rows, customerKey, options = {}) {
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0])) return [];
    const layout = clientSheetLayout(rows);
    const statementCol = sheetColumn(rows[0], '對帳單信箱');
    for (const name of orderedClientNames(customerKey)) {
        const row = clientSheetRow(rows, layout, name);
        if (!row) continue;
        const emails = emailsFromClientRow(row, layout, statementCol);
        if (emails.length) return emails;
    }
    const found = findClientSheetRow(rows, layout, customerKey, options);
    return emailsFromClientRow(found.row, layout, statementCol);
}

export function describeStatementContact(rows, customerKey, options = {}) {
    const key = String(customerKey || '').trim();
    const tried = clientLookupNames(key);
    if (!Array.isArray(rows) || !rows.length) {
        return {
            matched: false,
            matchedName: '',
            via: '',
            choice: '',
            emails: [],
            tried,
            hint: '客戶資料表沒有讀到，所以還不能確認這家的傳送方式與信箱。請按重新整理。',
        };
    }
    const layout = clientSheetLayout(rows);
    const found = findClientSheetRow(rows, layout, key, options);
    const statementCol = Array.isArray(rows[0]) ? sheetColumn(rows[0], '對帳單信箱') : -1;
    const emails = emailsFromClientRow(found.row, layout, statementCol);
    const choiceCol = Array.isArray(rows[0]) ? sheetColumn(rows[0], '傳送方式') : -1;
    const choice = found.row && choiceCol >= 0 ? normalizeDeliveryChoice(found.row[choiceCol]) : '';
    if (!found.row) {
        const taxId = lookupTaxId(key, options);
        const taxHint = taxId ? `統編 ${taxId}` : '沒有可用的統編';
        return {
            matched: false,
            matchedName: '',
            via: '',
            choice: '',
            emails: [],
            tried,
            hint: `客戶資料表對不到這張帳單的客戶列。帳單名稱是「${key}」，${taxHint}。系統會找「${tried.join('、')}」，也會用統編找唯一一列。請確認客戶資料表的飯店名稱或統編，或按重新整理後再看。`,
        };
    }
    if (!emails.length) {
        return {
            matched: true,
            matchedName: found.matchedName,
            via: found.via,
            choice,
            emails,
            tried,
            hint: `已對上客戶資料表「${found.matchedName}」，但「對帳單信箱」和「電子信箱」都是空白，不能用 Email 寄出。請先在客戶資料表填上信箱。`,
        };
    }
    return {
        matched: true,
        matchedName: found.matchedName,
        via: found.via,
        choice,
        emails,
        tried,
        hint: '',
    };
}

export function quoteInvoice(snapshot) {
    const amounts = splitTaxInclusive(statementPayable(snapshot));
    const buyer = buyerFromProfile(snapshot?.profile || {});
    return {
        ...amounts,
        buyer,
        startDate: snapshot?.startDate || '',
        endDate: snapshot?.endDate || '',
        period: `${snapshot?.startDate || ''} ~ ${snapshot?.endDate || ''}`,
        description: defaultItemDescription(snapshot?.startDate, snapshot?.endDate),
    };
}
