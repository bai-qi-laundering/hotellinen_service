// 洗滌登記表：品項順序、狀態、餐廳部門排除。品項要增刪時只改 WASH_ITEMS。

export const WASH_ITEMS = [
    '羽毛被',
    '枕頭',
    '床墊',
    '棉被',
    '毛毯',
    '坐墊',
    '抱枕套',
    '涼被',
    '嬰兒被',
    '嬰兒床裙',
    '嬰兒床包',
    '嬰兒頭圍',
    '嬰兒床圍',
    '嬰兒枕套',
    '門簾',
    '浴簾',
    '口布',
    '窗簾',
    '沙發套',
    '床尾巾',
    '床裙',
    '桌裙',
];

export const WASH_STATUS_PENDING = '待折疊';
export const WASH_STATUS_PARTIAL = '部分折疊';
export const WASH_STATUS_FOLDED = '已折疊';
export const WASH_STATUS_VOIDED = '已作廢';

export const WASH_REWORK_REASONS = ['髒污', '黃斑', '破損', '沒洗乾淨', '其他'];

export function washRecordShipped(record) {
    if (record?.status === WASH_STATUS_FOLDED) return true;
    return record?.status === WASH_STATUS_VOIDED && record?.previousStatus === WASH_STATUS_FOLDED;
}

export function washItemQty(line) {
    const qty = Number(line?.qty);
    return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

export function washItemFoldedQty(record, line) {
    if (washRecordShipped(record) && line?.foldedQty == null) return washItemQty(line);
    const folded = Number(line?.foldedQty || 0);
    return Number.isFinite(folded) && folded > 0 ? folded : 0;
}

export function washItemRewashQty(line) {
    const qty = Number(line?.rewashQty || 0);
    return Number.isFinite(qty) && qty > 0 ? qty : 0;
}

export function washItemOpenQty(record, line) {
    return Math.max(0, washItemQty(line) - washItemFoldedQty(record, line) - washItemRewashQty(line));
}

export function washItemOperatorDone(record, line) {
    return washItemQty(line) > 0 && washItemFoldedQty(record, line) >= washItemQty(line) && washItemRewashQty(line) === 0;
}

export function recordReadyForShip(record) {
    const items = (record?.items || []).filter(line => washItemQty(line) > 0);
    return items.length > 0 && items.every(line => washItemOperatorDone(record, line));
}

export function washOperatorProgress(record) {
    let total = 0;
    let folded = 0;
    let rewash = 0;
    for (const line of record?.items || []) {
        total += washItemQty(line);
        folded += washItemFoldedQty(record, line);
        rewash += washItemRewashQty(line);
    }
    return { total, folded, rewash, open: Math.max(0, total - folded - rewash) };
}

export function washFoldStatus(record) {
    if (washRecordShipped(record)) return WASH_STATUS_FOLDED;
    const progress = washOperatorProgress(record);
    if (progress.folded > 0 || progress.rewash > 0) return WASH_STATUS_PARTIAL;
    return WASH_STATUS_PENDING;
}
export const WASH_COLLECTION = 'wash_records';
export const BOSS_ADMIN_SESSION_KEY = 'baiqi_boss_admin_session';

// 部門名稱含這些字就當餐廳。餐飲部先收成餐飲，和盤點頁同一套。
export const RESTAURANT_DEPT_MARKERS = ['餐廳', '西餐', '中餐', '法餐', '餐飲', '酒吧'];

// 名稱本身沒有餐廳字，但是餐飲據點：鼎王分店、承億酒吧。
export const RESTAURANT_DEPT_EXACT = {
    鼎王: ['七賢', '富國', '無老鍋'],
    承億: ['BARKAO', 'BARPOOL'],
};

export function normalizeWashName(value) {
    return String(value || '').normalize('NFKC').replace(/\s+/g, '').trim();
}

export function normalizeWashDept(value) {
    const dept = normalizeWashName(value);
    return ['餐飲部', '房務部'].includes(dept) ? dept.slice(0, -1) : dept;
}

export function isRestaurantDepartment(baseName, deptName) {
    const dept = normalizeWashDept(deptName);
    if (!dept) return false;
    if (RESTAURANT_DEPT_MARKERS.some(marker => dept.includes(marker))) return true;
    const hotel = normalizeWashName(baseName);
    const exact = RESTAURANT_DEPT_EXACT[hotel] || RESTAURANT_DEPT_EXACT[baseName] || [];
    return exact.some(name => normalizeWashDept(name) === dept);
}

export function hotelDepartments(templateRows) {
    const structure = {};
    const hotels = [];
    for (const row of templateRows || []) {
        const base = String(row?.baseName || '').trim();
        const dept = String(row?.deptName || '').trim();
        if (!base) continue;
        if (!structure[base]) {
            structure[base] = [];
            hotels.push(base);
        }
        if (dept && !structure[base].includes(dept)) structure[base].push(dept);
    }
    return { hotels, structure };
}

export function isWashHiddenDepartment(deptName) {
    const dept = normalizeWashName(deptName);
    return dept.includes('特處') || dept.includes('回洗');
}

export function washHotelList(templateRows) {
    const { hotels, structure } = hotelDepartments(templateRows);
    const visible = [];
    const excluded = [];
    for (const hotel of hotels) {
        const departments = [];
        for (const dept of structure[hotel] || []) {
            if (isWashHiddenDepartment(dept)) excluded.push({ hotel, department: dept });
            else departments.push(dept);
        }
        if (departments.length) visible.push({ hotel, departments });
    }
    return { hotels: visible, excluded };
}

export function parseWashQty(value) {
    if (value === '' || value == null) return 0;
    const qty = Number(value);
    if (!Number.isInteger(qty) || qty < 0) throw new Error('數量必須是 0 或正整數');
    return qty;
}

export function washItemAlreadyListed(name, extraItems = [], items = WASH_ITEMS) {
    const item = String(name || '').trim();
    if (!item) return false;
    return items.includes(item) || extraItems.includes(item);
}

export function collectWashItems(qtyByItem, items = WASH_ITEMS) {
    const lines = [];
    const seen = new Set();
    for (const item of items) {
        seen.add(item);
        const qty = parseWashQty(qtyByItem?.[item]);
        if (qty > 0) lines.push({ item, qty });
    }
    // 臨時新增的品項不在固定清單裡，這次登記有填數量就一起送出。
    for (const [rawName, rawQty] of Object.entries(qtyByItem || {})) {
        const item = String(rawName || '').trim();
        if (!item || seen.has(item)) continue;
        seen.add(item);
        const qty = parseWashQty(rawQty);
        if (qty > 0) lines.push({ item, qty });
    }
    if (!lines.length) throw new Error('請至少填一項大於 0 的數量');
    return lines;
}
