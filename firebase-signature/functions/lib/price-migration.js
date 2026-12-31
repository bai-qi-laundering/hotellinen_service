// Plan Firebase → 價格總表 migration. Dry-run by default. Never deletes rows.
import { parsePriceCell, normalizePriceDate, sheetPricesFromRows } from './price-catalog.js';
import { canonicalCustomerName, customerNameVariants, itemNameVariants, AMBIGUOUS_NAME_NOTES } from './price-aliases.js';

export const PRICE_SHEET_ID = '1AI3RjKdCf5jtLYn7jJf2bYo9e_yaDUdQk7nklzsooBk';
export const PRICE_SHEET_TAB = '價格總表';
export const FINANCE_MASTER_URL = 'https://script.google.com/macros/s/AKfycbxkUiqCGa85QiI8P91p4DEnd6exOuQ4VnBt4r-hrrQHImE-3Bg0KO3yVR3_EbG5yHovtA/exec';
export const FIRESTORE_PROJECT = 'hotel-inventory-3a1ad';

export function splitPriceKey(key) {
    const text = String(key || '').trim();
    const cut = text.lastIndexOf('_');
    if (cut <= 0 || cut === text.length - 1) return null;
    const hotelLabel = text.slice(0, cut).trim();
    const item = text.slice(cut + 1).trim();
    if (!hotelLabel || !item) return null;
    const space = hotelLabel.indexOf(' ');
    if (space < 0) return { hotel: hotelLabel, dept: '', item, hotelLabel };
    return {
        hotel: hotelLabel.slice(0, space).trim(),
        dept: hotelLabel.slice(space + 1).trim(),
        item,
        hotelLabel,
    };
}

function rowHotelLabel(hotel, dept) {
    const name = String(hotel || '').trim();
    const department = String(dept || '').trim();
    return department && department !== name ? `${name} ${department}` : name;
}

function labelsMatch(left, right) {
    const a = customerNameVariants(left);
    const b = new Set(customerNameVariants(right));
    return a.some(name => b.has(name));
}

function itemsMatch(left, right) {
    const a = itemNameVariants(left);
    const b = new Set(itemNameVariants(right));
    return a.some(name => b.has(name));
}

export function indexSheetRows(rows) {
    const indexed = [];
    (rows || []).forEach((row, index) => {
        if (index === 0 || !Array.isArray(row)) return;
        const hotel = String(row[0] ?? '').trim();
        const dept = String(row[1] ?? '').trim();
        const item = String(row[2] ?? '').trim();
        if (!hotel || !item) return;
        const rawStart = String(row[4] ?? '').trim();
        const start = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(rawStart) ? normalizePriceDate(rawStart) : null;
        indexed.push({
            rowNumber: index + 1,
            hotel,
            dept,
            item,
            hotelLabel: rowHotelLabel(hotel, dept),
            price: parsePriceCell(row[3]),
            start,
            undated: !start,
            blank: parsePriceCell(row[3]) === null,
        });
    });
    return indexed;
}

function matchingRows(indexed, hotelLabel, item, { dated = null } = {}) {
    return indexed.filter(row => labelsMatch(row.hotelLabel, hotelLabel) && itemsMatch(row.item, item)
        && (dated ? row.start === dated : row.undated));
}

function writeHotelName(hotel) {
    return canonicalCustomerName(hotel) || hotel;
}

function planCustomPrice(indexed, key, price) {
    const parsed = splitPriceKey(key);
    const amount = parsePriceCell(price);
    if (!parsed || amount === null) {
        return { kind: 'skip', reason: '鍵或價格無法解析', key, price };
    }
    const undated = matchingRows(indexed, parsed.hotelLabel, parsed.item);
    const priced = undated.filter(row => !row.blank);
    const blanks = undated.filter(row => row.blank);
    if (priced.length) {
        const current = priced[priced.length - 1];
        if (current.price === amount) {
            return {
                kind: 'same', action: 'none', key, price: amount,
                hotel: parsed.hotel, dept: parsed.dept, item: parsed.item,
                sheetPrice: current.price, sheetRow: current.rowNumber,
                note: '試算表已有相同未標日期價錢',
            };
        }
        return {
            kind: 'conflict', action: 'none', key, price: amount,
            hotel: parsed.hotel, dept: parsed.dept, item: parsed.item,
            sheetPrice: current.price, sheetRow: current.rowNumber,
            source: 'custom_prices',
            note: '試算表已有不同的未標日期價錢，不覆寫',
        };
    }
    if (blanks.length) {
        const target = blanks[0];
        return {
            kind: 'fill-blank', action: 'fill-blank', key, price: amount,
            hotel: target.hotel, dept: target.dept, item: target.item,
            sheetRow: target.rowNumber, start: '',
            source: 'custom_prices',
            note: '空白價錢格填入 custom_prices，保留原本未標日期列',
        };
    }
    return {
        kind: 'append-undated', action: 'append', key, price: amount,
        hotel: writeHotelName(parsed.hotel), dept: parsed.dept, item: parsed.item,
        start: '', source: 'custom_prices',
        note: '試算表沒有這一列，附加未標日期列以保留今天的 custom_prices 行為',
    };
}

function planEffectiveRule(indexed, rule) {
    const parsed = splitPriceKey(rule?.key);
    const amount = parsePriceCell(rule?.price);
    const start = normalizePriceDate(rule?.start);
    if (!parsed || amount === null || !start) {
        return { kind: 'skip', reason: '生效規則無法解析', key: rule?.key, price: rule?.price, start: rule?.start };
    }
    const dated = matchingRows(indexed, parsed.hotelLabel, parsed.item, { dated: start });
    if (dated.length) {
        const current = dated[0];
        if (current.price === amount) {
            return {
                kind: 'same', action: 'none', key: rule.key, price: amount, start,
                hotel: parsed.hotel, dept: parsed.dept, item: parsed.item,
                sheetPrice: current.price, sheetRow: current.rowNumber,
                note: '試算表已有相同生效日與價錢',
            };
        }
        return {
            kind: 'conflict', action: 'none', key: rule.key, price: amount, start,
            hotel: parsed.hotel, dept: parsed.dept, item: parsed.item,
            sheetPrice: current.price, sheetRow: current.rowNumber,
            source: 'finance_effective_prices',
            note: '試算表同一生效日已有不同價錢，不覆寫',
        };
    }
    return {
        kind: 'append-dated', action: 'append', key: rule.key, price: amount, start,
        hotel: writeHotelName(parsed.hotel), dept: parsed.dept, item: parsed.item,
        source: 'finance_effective_prices',
        note: '附加有生效日的新列，不改舊列',
    };
}

export function planPriceMigration({ sheetRows = [], customPrices = {}, effectiveRules = [] } = {}) {
    const indexed = indexSheetRows(sheetRows);
    const actions = [];
    for (const [key, price] of Object.entries(customPrices || {})) {
        actions.push(planCustomPrice(indexed, key, price));
    }
    for (const rule of effectiveRules || []) {
        actions.push(planEffectiveRule(indexed, rule));
    }
    const counts = {
        same: actions.filter(row => row.kind === 'same').length,
        fillBlank: actions.filter(row => row.kind === 'fill-blank').length,
        appendUndated: actions.filter(row => row.kind === 'append-undated').length,
        appendDated: actions.filter(row => row.kind === 'append-dated').length,
        conflict: actions.filter(row => row.kind === 'conflict').length,
        skip: actions.filter(row => row.kind === 'skip').length,
    };
    return {
        sheetRowCount: Math.max((sheetRows || []).length - 1, 0),
        customPriceCount: Object.keys(customPrices || {}).length,
        effectiveRuleCount: (effectiveRules || []).length,
        parsedSheetKeys: Object.keys(sheetPricesFromRows(sheetRows)).length,
        counts,
        actions,
        ambiguousNotes: AMBIGUOUS_NAME_NOTES,
        writePlan: {
            fills: actions.filter(row => row.action === 'fill-blank'),
            appends: actions.filter(row => row.action === 'append').map(row => (
                [row.hotel, row.dept, row.item, row.price, row.start || '']
            )),
        },
    };
}

export function migrationSummaryZh(plan, { apply = false } = {}) {
    const lines = [
        apply ? '【寫入模式】會附加新列，並只填空白價錢格。' : '【預覽模式】沒有寫入試算表或 Firebase。',
        `價格總表資料列 ${plan.sheetRowCount}、解析出的價錢鍵 ${plan.parsedSheetKeys}。`,
        `Firebase custom_prices ${plan.customPriceCount} 筆、finance_effective_prices ${plan.effectiveRuleCount} 筆。`,
        `相同略過 ${plan.counts.same}、填空白 ${plan.counts.fillBlank}、附加未標日期 ${plan.counts.appendUndated}、附加生效日 ${plan.counts.appendDated}、衝突不寫 ${plan.counts.conflict}、無法解析 ${plan.counts.skip}。`,
        '衝突列請老闆決定以試算表或 Firebase 為準。腳本不會改已有價錢的舊列。',
        '空白格選擇填入，因為那一列已經是這個客戶／部門／品項；再附加一列會留下空白列，之後容易被填成另一個價錢。',
        '沒有對應列的 custom_prices 附加未標日期列，因為 custom_prices 本身沒有生效日。',
        'finance_effective_prices 一律附加有生效日的新列。',
    ];
    if (plan.counts.conflict) {
        lines.push('衝突：');
        for (const row of plan.actions.filter(item => item.kind === 'conflict').slice(0, 40)) {
            lines.push(`- ${row.hotel} ${row.dept} ${row.item}${row.start ? ' ' + row.start : ''}：Firebase ${row.price}，試算表第 ${row.sheetRow} 列 ${row.sheetPrice}`);
        }
        if (plan.counts.conflict > 40) lines.push(`- 其餘 ${plan.counts.conflict - 40} 筆見 CSV／JSON`);
    }
    lines.push('未自動對上的名稱：');
    for (const note of plan.ambiguousNotes) lines.push(`- ${note}`);
    return lines.join('\n');
}

export function migrationCsv(plan) {
    const header = ['kind', 'action', 'source', 'hotel', 'dept', 'item', 'price', 'start', 'sheetPrice', 'sheetRow', 'note'];
    const escape = value => {
        const text = value === null || value === undefined ? '' : String(value);
        return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    return [header.join(','), ...plan.actions.map(row => header.map(key => escape(row[key])).join(','))].join('\n');
}

export function appendRowValues(action) {
    return [action.hotel, action.dept, action.item, action.price, action.start || ''];
}
