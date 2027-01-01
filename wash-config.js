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
];

export const WASH_STATUS_PENDING = '待折疊';
export const WASH_STATUS_FOLDED = '已折疊';
export const WASH_STATUS_VOIDED = '已作廢';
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

export function washHotelList(templateRows) {
    const { hotels, structure } = hotelDepartments(templateRows);
    const excluded = [];
    const visible = [];
    for (const hotel of hotels) {
        const kept = [];
        for (const dept of structure[hotel] || []) {
            if (isRestaurantDepartment(hotel, dept)) excluded.push({ hotel, department: dept });
            else kept.push(dept);
        }
        if (kept.length) visible.push({ hotel, departments: kept });
    }
    return { hotels: visible, excluded };
}

export function parseWashQty(value) {
    if (value === '' || value == null) return 0;
    const qty = Number(value);
    if (!Number.isInteger(qty) || qty < 0) throw new Error('數量必須是 0 或正整數');
    return qty;
}

export function collectWashItems(qtyByItem, items = WASH_ITEMS) {
    const lines = [];
    for (const item of items) {
        const qty = parseWashQty(qtyByItem?.[item]);
        if (qty > 0) lines.push({ item, qty });
    }
    if (!lines.length) throw new Error('請至少填一項大於 0 的數量');
    return lines;
}
