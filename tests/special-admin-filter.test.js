import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { departmentReadPlan } from '../special-flow.js';
import { SPECIAL_IN_PROGRESS_STATUSES, liveStatusGroups } from '../special-status.js';
import {
    mergeSpecialDocs,
    normalizeSpecialItem,
    normalizeSpecialName,
    partitionSpecialRows,
    specialHotelChoices,
    specialHotelMatches,
    specialItemChoices,
    specialItemMatches,
} from '../special-admin-filter.js';

const START = '2026-12-01';
const END = '2026-12-04';

function row(fields) {
    return { deleted: false, officeName: '', ...fields };
}

test('an in-progress item older than the range is included and a deleted or sent one is not', () => {
    const rows = [
        row({ id: 'skirt', hotel: '巨蛋', item: '特處桌裙', officeName: '桌裙', receivedDate: '2026-11-15', status: '待摺疊' }),
        row({ id: 'sent', hotel: '巨蛋', item: '特處桌裙', receivedDate: '2026-11-15', status: '已送出' }),
        row({ id: 'gone', hotel: '巨蛋', item: '特處桌裙', receivedDate: '2026-11-15', status: '待洗滌', deleted: true }),
        row({ id: 'blank', hotel: '巨蛋', item: '特處枕套', receivedDate: '', status: '待撐開' }),
        row({ id: 'twice', hotel: '巨蛋', item: '特處浴巾', receivedDate: '2026-11-02', status: '重工中' }),
        row({ id: 'twice', hotel: '巨蛋', item: '特處浴巾', receivedDate: '2026-11-02', status: '重工中' }),
        row({ id: 'hold', hotel: '巨蛋一般', item: '特處方巾', receivedDate: '2026-12-02', status: '數量不符' }),
        row({ id: 'signed', hotel: '鉑麗', item: '特處枕頭', receivedDate: '2026-12-03', status: '已簽名' }),
        row({ id: 'shipped', hotel: '鉑麗', item: '特處浴巾', receivedDate: '2026-12-03', status: '已送出' }),
    ];
    const view = partitionSpecialRows(rows, { start: START, end: END });
    assert.deepEqual(view.outside.map(item => item.id), ['skirt', 'twice', 'blank']);
    assert.deepEqual(view.inside.map(item => item.id), ['shipped', 'signed', 'hold']);
    assert.equal(view.outside.some(item => item.id === 'gone' || item.id === 'sent'), false);
    assert.equal(view.inside.some(item => item.id === 'skirt'), false);
});

test('hotel family includes prefix branches, and 只看 stays exact', () => {
    const names = ['鉑麗', '巨蛋一般', '巨蛋', '富野', '富野汽旅', 'H2O', 'H2O 西餐', '良一', '良西', '良站前', '文旅', '文旅一心館'];
    const choices = specialHotelChoices(names);
    const choice = (mode, name) => choices.find(item => item.mode === mode && item.name === name);
    const egg = choice('family', '巨蛋');
    const eggOnly = choice('exact', '巨蛋');
    assert.equal(egg.label, '巨蛋（含 巨蛋一般）');
    assert.equal(specialHotelMatches('巨蛋一般', egg.value), true);
    assert.equal(specialHotelMatches('巨蛋 一般', egg.value), true);
    assert.equal(specialHotelMatches('巨蛋　一般', egg.value), true);
    assert.equal(specialHotelMatches('巨 蛋', egg.value), true);
    assert.equal(specialHotelMatches('新巨蛋', egg.value), false);
    assert.equal(specialHotelMatches('鉑麗', egg.value), false);
    assert.equal(specialHotelMatches('巨蛋一般', eggOnly.value), false);
    assert.equal(specialHotelMatches('巨 蛋', eggOnly.value), true);

    assert.equal(specialHotelMatches('富野汽旅', choice('exact', '富野').value), false);
    assert.equal(specialHotelMatches('富野汽旅', choice('family', '富野').value), true);
    assert.equal(specialHotelMatches('H2O 西餐', choice('exact', 'H2O').value), false);
    assert.equal(specialHotelMatches('Ｈ２Ｏ', choice('exact', 'H2O').value), true);
    assert.equal(specialHotelMatches('文旅一心館', choice('exact', '文旅').value), false);
    assert.equal(specialHotelMatches('文旅一心館', choice('family', '文旅').value), true);
    assert.equal(choices.some(item => item.mode === 'family' && item.name === '良一'), false);
    assert.equal(specialHotelMatches('良西', choice('exact', '良一').value), false);
    assert.equal(specialHotelMatches('良站前', choice('exact', '良一').value), false);

    const madeUp = specialHotelChoices(['測試', '測試分店']);
    assert.equal(madeUp.find(item => item.mode === 'family').label, '測試（含 測試分店）');
    assert.equal(specialHotelMatches('測試分店', 'family:測試'), true);
    assert.equal(specialHotelMatches('測試分店', 'exact:測試'), false);

    const many = specialHotelChoices(['甲', '甲一', '甲二', '甲三', '甲四']);
    assert.equal(many.find(item => item.mode === 'family' && item.name === '甲').label, '甲（含 4 個分店）');
    assert.deepEqual(many.filter(item => item.mode === 'exact').map(item => item.name), ['甲', '甲一', '甲二', '甲三', '甲四']);

    assert.equal(normalizeSpecialName('花季Ａ館'), normalizeSpecialName('花季A館'));
    assert.equal(specialHotelMatches('花季A館', 'family:花季'), true);
    assert.equal(specialHotelMatches('花季Ａ館', 'exact:花季'), false);
    const seasonal = specialHotelChoices(['花季', '花季Ａ館']);
    assert.equal(specialHotelMatches('花季A館', seasonal.find(item => item.mode === 'exact' && item.name === '花季Ａ館').value), true);
});

test('item filter matches item or officeName, with or without the 特處 prefix', () => {
    const skirt = { item: '特處桌裙', officeName: '桌裙' };
    assert.equal(specialItemMatches(skirt, '桌裙'), true);
    assert.equal(specialItemMatches(skirt, '特處桌裙'), true);
    assert.equal(specialItemMatches(skirt, '特處 桌裙'), true);
    assert.equal(normalizeSpecialItem('特處特處桌裙'), '桌裙');
    const pillow = { item: '特處枕套', officeName: '枕套（烘）' };
    assert.equal(specialItemMatches(pillow, '枕套'), true);
    assert.equal(specialItemMatches(pillow, '枕套（烘）'), true);
    assert.equal(specialItemMatches(pillow, '浴巾'), false);
    assert.equal(specialItemMatches(pillow, ''), true);
    const names = ['巨蛋', '巨蛋一般'];
    const family = specialHotelChoices(names).find(item => item.mode === 'family').value;
    const view = partitionSpecialRows([
        row({ id: 'egg', hotel: '巨蛋', item: '特處桌裙', officeName: '布裙', receivedDate: '2026-11-20', status: '待摺疊' }),
        row({ id: 'branch', hotel: '巨蛋一般', item: '布裙', officeName: '特處桌裙', receivedDate: '2026-11-18', status: '已簽名' }),
        row({ id: 'other', hotel: '鉑麗', item: '特處桌裙', receivedDate: '2026-11-18', status: '待洗滌' }),
        row({ id: 'towel', hotel: '巨蛋', item: '特處浴巾', officeName: '浴巾', receivedDate: '2026-11-18', status: '待洗滌' }),
    ], { start: START, end: END, hotel: family, item: '桌裙' });
    assert.deepEqual(view.outside.map(item => item.id), ['egg', 'branch']);
    const choices = specialItemChoices([
        { item: '桌裙', officeName: '特處桌裙' },
        { item: '特處枕套', officeName: '枕套（烘）' },
    ]);
    assert.equal(choices.find(item => normalizeSpecialItem(item.value) === '桌裙').value, '特處桌裙');
    assert.equal(choices.find(item => normalizeSpecialItem(item.value) === '枕套').value, '特處枕套');
    assert.equal(choices.some(item => item.value === '枕套（烘）'), true);
});

test('range rows and in-progress rows merge by document id', () => {
    const merged = mergeSpecialDocs([
        [{ id: 'a', status: '已送出', receivedDate: '2026-12-02' }, { id: 'b', status: '已送出' }],
        [{ id: 'a', status: '待洗滌' }, { id: 'c', status: '待摺疊', receivedDate: '2026-11-01' }],
    ]);
    assert.deepEqual(merged.map(item => item.id), ['a', 'b', 'c']);
    assert.equal(merged[0].status, '已送出');
    const view = partitionSpecialRows(merged, { start: START, end: END });
    assert.deepEqual(view.outside.map(item => item.id), ['c']);
    assert.deepEqual(view.inside.map(item => item.id), ['a']);
});

test('in-progress statuses are exactly the department queues, and 已送出 stays dated', () => {
    const seen = [];
    for (const dept of ['wash', 'spread', 'fold', 'office']) {
        const plan = departmentReadPlan(dept);
        for (const status of [...plan.statuses, ...(plan.upstream || [])]) {
            if (!seen.includes(status)) seen.push(status);
        }
    }
    assert.deepEqual(seen, [...SPECIAL_IN_PROGRESS_STATUSES]);
    assert.equal(seen.includes('已送出'), false);
    assert.ok(SPECIAL_IN_PROGRESS_STATUSES.length <= 10);
    assert.deepEqual(liveStatusGroups(departmentReadPlan('wash')), [['待洗滌']]);
    assert.deepEqual(liveStatusGroups(departmentReadPlan('fold')), [['待摺疊', '重工中']]);
    assert.deepEqual(liveStatusGroups(departmentReadPlan('office')), [
        ['已簽名'],
        ['待洗滌', '待撐開', '待摺疊', '重工中', '數量不符'],
    ]);
    assert.equal(liveStatusGroups({ statuses: ['已送出', '待洗滌'], upstream: ['待洗滌'] }).flat().includes('已送出'), false);
});

test('admin and department pages share the status module, and office history is unchanged', () => {
    const admin = fs.readFileSync(new URL('../boss_admin.html', import.meta.url), 'utf8');
    const page = fs.readFileSync(new URL('../special.html', import.meta.url), 'utf8');
    const filter = fs.readFileSync(new URL('../special-admin-filter.js', import.meta.url), 'utf8');
    assert.match(admin, /special-status\.js/);
    assert.match(page, /special-status\.js/);
    assert.equal(/from ['"].*flower-branch/.test(filter), false);
    assert.equal(/from ['"].*inventory-hotel/.test(filter), false);

    const load = admin.slice(admin.indexOf('window.loadSpecialData'), admin.indexOf('function stableFlowerData'));
    assert.match(load, /readAdminPeriod\('special_items'/);
    assert.match(load, /where\('status', 'in', \[\.\.\.SPECIAL_IN_PROGRESS_STATUSES\]\)/);
    assert.match(load, /mergeSpecialDocs/);
    const filters = admin.slice(admin.indexOf('function applySpecialFilters'), admin.indexOf('window.applySpecialFilters'));
    assert.equal(filters.includes('readAdminPeriod'), false);
    assert.equal(filters.includes('getDocs'), false);
    assert.match(filters, /進行中（不限日期）/);
    assert.match(admin, /fltSpHotel[\s\S]{0,160}onchange="applySpecialFilters\(\)"/);
    assert.match(admin, /spStartDate\.addEventListener\('change', \(\) => window\.loadSpecialData\(\)\)/);

    const subscribe = page.slice(page.indexOf('function subscribeSpecial'), page.indexOf('async function loadConfig'));
    assert.match(subscribe, /liveStatusGroups\(plan\)/);
    assert.match(subscribe, /plan\.discrepancy/);
    assert.match(subscribe, /plan\.sentByShipDate/);
    assert.match(subscribe, /shipDate/);
    assert.equal(subscribe.includes('SPECIAL_IN_PROGRESS_STATUSES'), false);
    assert.match(page, /groupOfficeHistory/);
    assert.match(page, /data-office-history-card/);
    assert.match(page, /toggle-office-history/);
});
