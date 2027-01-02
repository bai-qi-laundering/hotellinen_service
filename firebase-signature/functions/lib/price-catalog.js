// Shared price lookup for the finance page, statements, and the signature function.
// A blank cell or a failed read is "unknown", never $0. An explicit 0 stays 0.
// Dated rows win by latest start <= usage date. On the same start date, a
// finance save wins over a sheet row. Only a sheet row with a strictly later
// start date overrides that save. Undated sheet prices apply before the first
// dated start. Firebase finance_effective_prices and custom_prices remain a
// transition fallback.
import './flower-branch.js';
import { customerNameVariants, itemNameVariants } from './price-aliases.js';

// Set to false after 價格總表 holds every billed price. Tests may override per call.
export const PRICE_FIREBASE_FALLBACK = true;

export function parsePriceCell(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (value === null || value === undefined) return null;
    const text = String(value).trim()
        .replace(/,/g, '')
        .replace(/＄/g, '$')
        .replace(/^NT\$/i, '')
        .replace(/^\$/, '')
        .replace(/元$/, '')
        .trim();
    if (text === '') return null;
    const price = Number(text);
    return Number.isFinite(price) ? price : null;
}

export function normalizePriceName(value) {
    return String(value || '').normalize('NFKC').replace(/[\s\u3000]+/g, ' ').trim();
}

export function normalizePriceDate(value) {
    const text = String(value ?? '').trim();
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
    if (!match) return null;
    const [, y, m, d] = match;
    const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
    if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() + 1 !== Number(m) || date.getUTCDate() !== Number(d)) return null;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
}

export function sheetPricesFromRows(rows) {
    const prices = {};
    (rows || []).forEach((row, index) => {
        if (index === 0 || !Array.isArray(row)) return;
        const hotel = normalizePriceName(row[0]);
        const dept = normalizePriceName(row[1]);
        const item = normalizePriceName(row[2]);
        const price = parsePriceCell(row[3]);
        if (!hotel || !item || price === null) return;
        const combined = dept && dept !== hotel ? `${hotel} ${dept}` : hotel;
        const key = `${combined}_${item}`;
        const rawStart = String(row[4] ?? '').trim();
        if (!rawStart || !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(rawStart)) {
            // 空白或尺寸備註（例如「(總套)(83.5*66)」）不是生效日。價錢仍入表，
            // 避免一列備註讓後面的客衣「統一折扣」整份被丟掉。
            if (prices[key] && typeof prices[key] === 'object') {
                if (parsePriceCell(prices[key].baseline) === null) prices[key].baseline = price;
            } else prices[key] = price;
            return;
        }
        const start = normalizePriceDate(rawStart);
        if (!start) throw new Error(`價格總表第 ${index + 1} 列生效日無效，請填 YYYY-MM-DD`);
        if (!prices[key] || typeof prices[key] !== 'object') {
            prices[key] = { baseline: parsePriceCell(prices[key]), history: [] };
        }
        const duplicate = prices[key].history.find(rule => rule.start === start);
        if (duplicate && duplicate.price !== price) throw new Error(`價格總表第 ${index + 1} 列有同品項同生效日的不同價格`);
        if (!duplicate) prices[key].history.push({ start, price });
    });
    return prices;
}

export function datedPrice(rules, hotel, item, date) {
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
    const key = normalizePriceKey(`${hotel}_${item}`);
    const matches = (rules || [])
        .filter(rule => rule && normalizePriceKey(rule.key) === key && String(rule.start || '') <= date)
        .sort((a, b) => String(b.start).localeCompare(String(a.start)));
    for (const rule of matches) {
        const price = parsePriceCell(rule.price);
        if (price !== null) return price;
    }
    return null;
}

function lookup(map, key) {
    if (!map) return null;
    if (Object.prototype.hasOwnProperty.call(map, key)) {
        const value = map[key];
        return parsePriceCell(value && typeof value === 'object' ? value.baseline : value);
    }
    const want = normalizePriceKey(key);
    for (const [existing, value] of Object.entries(map)) {
        if (normalizePriceKey(existing) !== want) continue;
        return parsePriceCell(value && typeof value === 'object' ? value.baseline : value);
    }
    return null;
}

function sheetEntry(map, key) {
    if (!map) return undefined;
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key];
    const want = normalizePriceKey(key);
    for (const [existing, value] of Object.entries(map)) {
        if (normalizePriceKey(existing) === want) return value;
    }
    return undefined;
}

export function normalizePriceKey(key) {
    const parsed = splitPriceKey(key);
    if (!parsed) return normalizePriceName(key);
    return `${parsed.hotelLabel}_${parsed.item}`;
}

function guestLaundryLabels(hotel, deptName = '') {
    const name = normalizePriceName(hotel);
    const dept = normalizePriceName(deptName);
    const labels = [];
    const add = label => {
        const text = normalizePriceName(label);
        if (text && !labels.includes(text)) labels.push(text);
    };
    if (dept.includes('客衣')) add(name.endsWith('客衣') ? name : `${name} ${dept}`.trim());
    if (/(?:^|\s)客衣$/.test(name)) add(name);
    for (const variant of customerNameVariants(name)) {
        if (dept.includes('客衣')) add(variant.endsWith('客衣') ? variant : `${variant} ${dept}`.trim());
        if (/(?:^|\s)客衣$/.test(variant)) add(variant);
    }
    return labels;
}

function sheetPriceForDate(value, date) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'object') return parsePriceCell(value);
    const dated = normalizePriceDate(date);
    const history = Array.isArray(value.history) ? value.history : [];
    if (dated) {
        const match = history
            .filter(rule => normalizePriceDate(rule?.start) && rule.start <= dated && parsePriceCell(rule.price) !== null)
            .sort((a, b) => String(b.start).localeCompare(String(a.start)))[0];
        if (match) return parsePriceCell(match.price);
    }
    return parsePriceCell(value.baseline);
}

export function guestLaundryUniformPrice(record, sheetPrices) {
    const hotel = record && typeof record === 'object' ? record.hotel : record;
    const dept = record && typeof record === 'object' ? record.deptName : '';
    const date = record && typeof record === 'object' ? record.date : null;
    if (!sheetPrices) return null;
    for (const label of guestLaundryLabels(hotel, dept)) {
        const key = `${label}_統一折扣`;
        const entry = sheetEntry(sheetPrices, key);
        if (entry === undefined) continue;
        const price = sheetPriceForDate(entry, date);
        if (price !== null) return price;
    }
    return null;
}

function priceHotels(hotel) {
    const name = normalizePriceName(hotel);
    const labels = [];
    const add = value => {
        const text = normalizePriceName(value);
        if (text && !labels.includes(text)) labels.push(text);
    };
    add(name);
    for (const extra of globalThis.FlowerBranch?.priceLookupLabels?.(name) || []) add(extra);
    if (name === '巨蛋 一般處理' || name === '巨蛋一般 一般處理' || name === '巨蛋 一般 一般處理') {
        for (const extra of ['巨蛋 一般 一般處理', '巨蛋一般 一般處理', '巨蛋 一般處理']) add(extra);
    }
    for (const label of [...labels]) {
        for (const variant of customerNameVariants(label)) add(variant);
    }
    return labels;
}

function fallbackEnabled(flag) {
    return flag === undefined ? PRICE_FIREBASE_FALLBACK : !!flag;
}

export function isLegacyPriceSource(source) {
    return source === 'effective' || source === 'firebase' || source === 'firebase-unified';
}

function sheetDatedMatch(sheetPrices, hotel, item, date) {
    if (!normalizePriceDate(date) || !sheetPrices) return null;
    const items = itemNameVariants(item);
    const labels = priceHotels(hotel);
    const collect = itemNames => {
        const hits = [];
        for (const label of labels) {
            for (const itemName of itemNames) {
                const sheet = sheetEntry(sheetPrices, `${label}_${itemName}`);
                const history = sheet && typeof sheet === 'object' && Array.isArray(sheet.history) ? sheet.history : [];
                const match = history
                    .filter(rule => normalizePriceDate(rule?.start) && rule.start <= date && parsePriceCell(rule.price) !== null)
                    .sort((a, b) => String(b.start).localeCompare(String(a.start)))[0];
                if (match) hits.push({ price: parsePriceCell(match.price), start: match.start, itemName, label });
            }
        }
        return hits;
    };
    const pick = hits => {
        if (!hits.length) return null;
        const prices = [...new Set(hits.map(hit => hit.price))];
        if (prices.length > 1) return { ambiguous: true };
        hits.sort((a, b) => String(b.start).localeCompare(String(a.start)));
        return hits[0];
    };
    return pick(collect(items.slice(0, 1))) || pick(collect(items.slice(1)));
}

function undatedLookup(map, hotel, item) {
    if (!map) return { price: null };
    const items = itemNameVariants(item);
    const labels = priceHotels(hotel);
    const collect = itemNames => {
        const hits = [];
        for (const label of labels) {
            for (const itemName of itemNames) {
                const price = lookup(map, `${label}_${itemName}`);
                if (price !== null) hits.push({ price, itemName, label });
            }
        }
        return hits;
    };
    const pick = hits => {
        if (!hits.length) return null;
        const prices = [...new Set(hits.map(hit => hit.price))];
        if (prices.length > 1) return { ambiguous: true, price: null };
        return hits[0];
    };
    return pick(collect(items.slice(0, 1))) || pick(collect(items.slice(1))) || { price: null };
}

function firebaseDatedMatch(rules, hotel, item, date) {
    if (!normalizePriceDate(date)) return null;
    const items = itemNameVariants(item);
    const labels = priceHotels(hotel);
    const collect = itemNames => {
        const hits = [];
        for (const label of labels) {
            for (const itemName of itemNames) {
                const key = normalizePriceKey(`${label}_${itemName}`);
                const match = (rules || [])
                    .filter(rule => normalizePriceKey(rule?.key) === key && normalizePriceDate(rule.start) && rule.start <= date && parsePriceCell(rule.price) !== null)
                    .sort((a, b) => String(b.start).localeCompare(String(a.start)) || String(b.savedAt || b.updatedAt || '').localeCompare(String(a.savedAt || a.updatedAt || '')))[0];
                if (match) hits.push({ price: parsePriceCell(match.price), start: match.start, savedAt: match.savedAt || match.updatedAt || '' });
            }
        }
        return hits;
    };
    const pick = hits => {
        if (!hits.length) return null;
        const prices = [...new Set(hits.map(hit => hit.price))];
        if (prices.length > 1) return { ambiguous: true };
        hits.sort((a, b) => String(b.start).localeCompare(String(a.start)));
        return hits[0];
    };
    return pick(collect(items.slice(0, 1))) || pick(collect(items.slice(1)));
}

// Latest dated row whose start <= usage date. Same-day ties go to the finance
// save, because sheet rows have no savedAt. A sheet row wins only when its
// start date is strictly later than the save and still <= the usage date.
function datedCatalogMatch(sheetPrices, rules, hotel, item, date, firebaseFallback) {
    const sheetDated = sheetDatedMatch(sheetPrices, hotel, item, date);
    if (sheetDated?.ambiguous) return { ambiguous: true };
    const firebaseDated = fallbackEnabled(firebaseFallback)
        ? firebaseDatedMatch(rules, hotel, item, date)
        : null;
    if (firebaseDated?.ambiguous) return { ambiguous: true };
    if (sheetDated && firebaseDated) {
        if (String(sheetDated.start) > String(firebaseDated.start)) {
            return { price: sheetDated.price, start: sheetDated.start, source: 'sheet-effective' };
        }
        return { price: firebaseDated.price, start: firebaseDated.start, source: 'effective' };
    }
    if (sheetDated) return { price: sheetDated.price, start: sheetDated.start, source: 'sheet-effective' };
    if (firebaseDated) return { price: firebaseDated.price, start: firebaseDated.start, source: 'effective' };
    return null;
}

export function splitPriceKey(key) {
    const text = normalizePriceName(key);
    const cut = text.lastIndexOf('_');
    if (cut <= 0 || cut === text.length - 1) return null;
    const hotelLabel = normalizePriceName(text.slice(0, cut));
    const item = normalizePriceName(text.slice(cut + 1));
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

export function sheetRowFromEffectiveRule(rule) {
    const parsed = splitPriceKey(rule?.key);
    const price = parsePriceCell(rule?.price);
    const start = normalizePriceDate(rule?.start);
    if (!parsed || price === null || !start) return null;
    return [parsed.hotel, parsed.dept, parsed.item, price, start];
}

function sheetRowDate(row) {
    const rawStart = String(row?.[4] ?? '').trim();
    return /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(rawStart) ? normalizePriceDate(rawStart) : null;
}

// Append a dated 價格總表 row. Same hotel/dept/item/date updates that row so a
// second save on the same day does not create a contradictory duplicate.
export function upsertDatedSheetRows(rows, updates) {
    const next = (rows || []).map(row => Array.isArray(row) ? [...row] : row);
    if (!next.length) next.push(['飯店名稱', '部門分類', '品項名稱', '價格', '啟用日']);
    for (const update of updates || []) {
        const row = Array.isArray(update) ? update : sheetRowFromEffectiveRule(update);
        if (!row) continue;
        const hotel = normalizePriceName(row[0]);
        const dept = normalizePriceName(row[1]);
        const item = normalizePriceName(row[2]);
        const price = parsePriceCell(row[3]);
        const start = normalizePriceDate(row[4]);
        if (!hotel || !item || price === null || !start) continue;
        const index = next.findIndex((existing, rowIndex) => {
            if (rowIndex === 0 || !Array.isArray(existing)) return false;
            return normalizePriceName(existing[0]) === hotel
                && normalizePriceName(existing[1]) === dept
                && normalizePriceName(existing[2]) === item
                && sheetRowDate(existing) === start;
        });
        if (index >= 0) {
            next[index][0] = hotel;
            next[index][1] = dept;
            next[index][2] = item;
            next[index][3] = price;
            next[index][4] = start;
        } else next.push([hotel, dept, item, price, start]);
    }
    return next;
}

export function applyDatedPriceToSheetPrices(sheetPrices, rule) {
    const next = { ...(sheetPrices || {}) };
    const key = normalizePriceKey(rule?.key);
    const price = parsePriceCell(rule?.price);
    const start = normalizePriceDate(rule?.start);
    if (!key || price === null || !start) return next;
    const current = sheetEntry(next, key);
    const history = current && typeof current === 'object' && Array.isArray(current.history)
        ? current.history.filter(item => normalizePriceDate(item?.start) !== start)
        : [];
    history.push({ start, price });
    for (const existing of Object.keys(next)) {
        if (existing !== key && normalizePriceKey(existing) === key) delete next[existing];
    }
    next[key] = {
        baseline: current && typeof current === 'object' ? parsePriceCell(current.baseline) : parsePriceCell(current),
        history,
    };
    return next;
}

function unifiedFallback(hotel, item, sheetPrices, customPrices, firebaseFallback) {
    for (const label of priceHotels(hotel)) {
        const sheetUnified = lookup(sheetPrices, `${label}_統一折扣`);
        if (sheetUnified !== null) return { price: sheetUnified, source: 'sheet-unified' };
    }
    if (!firebaseFallback) return null;
    for (const label of priceHotels(hotel)) {
        const customUnified = lookup(customPrices, `${label}_統一折扣`);
        if (customUnified !== null) return { price: customUnified, source: 'firebase-unified' };
    }
    return null;
}

// Latest dated price, then undated sheet, then Firebase custom_prices.
export function catalogPrice({
    hotel, item, date = null, rules = [], customPrices = {}, sheetPrices = {},
    firebaseFallback,
} = {}) {
    const allowFirebase = fallbackEnabled(firebaseFallback);
    const uniform = guestLaundryUniformPrice({ hotel, date }, sheetPrices);
    if (uniform !== null) return { price: uniform, source: 'sheet-unified' };

    const dated = datedCatalogMatch(sheetPrices, rules, hotel, item, date, allowFirebase);
    if (dated?.ambiguous) return { price: null, source: 'ambiguous' };
    if (dated) return { price: dated.price, source: dated.source };

    const sheet = undatedLookup(sheetPrices, hotel, item);
    if (sheet.ambiguous) return { price: null, source: 'ambiguous' };
    if (sheet.price !== null) return { price: sheet.price, source: 'sheet' };

    if (allowFirebase) {
        const custom = undatedLookup(customPrices, hotel, item);
        if (custom.ambiguous) return { price: null, source: 'ambiguous' };
        if (custom.price !== null) return { price: custom.price, source: 'firebase' };
    }

    const unified = unifiedFallback(hotel, item, sheetPrices, customPrices, allowFirebase);
    if (unified) return unified;
    return { price: null, source: 'missing' };
}

function applyHoliday(price, percent) {
    const rate = Number(percent) || 0;
    if (!rate) return price;
    return Math.round((price * (1 + rate / 100) + Number.EPSILON) * 10) / 10;
}

function catalogWithoutRecorded(record, catalog) {
    return catalogPrice({
        hotel: record?.hotel,
        item: record?.item,
        date: record?.date,
        rules: catalog?.rules || catalog?.effectivePriceRules || [],
        customPrices: catalog?.customPrices || {},
        sheetPrices: catalog?.sheetPrices || {},
        firebaseFallback: catalog?.firebaseFallback,
    });
}

// Recorded slip prices stay in use when no dated row applies that day.
// A dated sheet row or Firebase save still overrides a saved or sign-off price.
export function resolveRecordPrice(record, catalog, holidayPercent = 0) {
    const allowFirebase = fallbackEnabled(catalog?.firebaseFallback);
    const uniform = guestLaundryUniformPrice(record, catalog?.sheetPrices);
    if (uniform !== null) {
        return { price: applyHoliday(uniform, holidayPercent), source: 'sheet-unified', legacy: false };
    }
    const dated = datedCatalogMatch(
        catalog?.sheetPrices,
        catalog?.rules || catalog?.effectivePriceRules,
        record?.hotel,
        record?.item,
        record?.date,
        allowFirebase,
    );
    if (dated?.ambiguous) return { price: null, source: 'ambiguous', legacy: false };
    if (dated) {
        return {
            price: applyHoliday(dated.price, holidayPercent),
            source: dated.source,
            legacy: isLegacyPriceSource(dated.source),
        };
    }
    const sheetUndated = undatedLookup(catalog?.sheetPrices, record?.hotel, record?.item);
    if (sheetUndated.ambiguous) return { price: null, source: 'ambiguous', legacy: false };
    if (record?.manualPriceOverride) {
        const price = parsePriceCell(record.currentPrice !== undefined ? record.currentPrice : record.savedPrice);
        return { price, source: 'manual', legacy: false };
    }
    let original = null;
    let source = 'missing';
    if (record?.savedPrice !== undefined && record.savedPrice !== null && record.savedPrice !== '') {
        original = parsePriceCell(record.savedPrice);
        if (original !== null) source = 'saved';
    }
    if (original === null) {
        if (sheetUndated.price !== null) {
            original = sheetUndated.price;
            source = 'sheet';
        } else {
            const found = catalogWithoutRecorded(record, { ...catalog, firebaseFallback: allowFirebase });
            original = found.price;
            source = found.source;
        }
    }
    if (original === null) return { price: null, source, legacy: false };
    return { price: applyHoliday(original, holidayPercent), source, legacy: isLegacyPriceSource(source) };
}

// null means the price was not found. Callers must not turn that into $0.
export function unitPriceForRecord(record, catalog, holidayPercent = 0) {
    return resolveRecordPrice(record, catalog, holidayPercent).price;
}

export function mergePriceCatalog(previous = {}, update = {}) {
    const next = {
        sheetPrices: previous.sheetPrices || {},
        customPrices: previous.customPrices || {},
        effectivePriceRules: previous.effectivePriceRules || [],
        sheetClients: previous.sheetClients || {},
    };
    if (update.sheetPrices && Object.keys(update.sheetPrices).length) next.sheetPrices = update.sheetPrices;
    if (update.customPrices && Object.keys(update.customPrices).length) next.customPrices = update.customPrices;
    if (Array.isArray(update.effectivePriceRules) && update.effectivePriceRules.length) next.effectivePriceRules = update.effectivePriceRules;
    if (update.sheetClients && Object.keys(update.sheetClients).length) next.sheetClients = update.sheetClients;
    return next;
}

export function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export async function attemptWithBackoff(task, { attempts = 3, delayMs = 400, onRetry } = {}) {
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0) {
            if (onRetry) onRetry(attempt, attempts, lastError);
            await sleep(delayMs * 2 ** (attempt - 1));
        }
        try {
            return await task(attempt);
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError || '讀取失敗'));
}
