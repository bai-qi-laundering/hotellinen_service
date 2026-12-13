
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../firebase-signature/functions/lib/flower-branch.js';
import '../firebase-signature/functions/lib/inventory-open-date.js';
import { computeShipDate, isSameDayRule, shipDateLabel } from '../special-shipdate.js';

const O = globalThis.InventoryOpenDate;
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');
// sendwash-core.js is a UMD file; this package is type=module, so run it with a CommonJS-style module object.
const coreSandbox = { module: { exports: {} } };
vm.runInNewContext(read('sendwash-core.js'), coreSandbox);
const core = coreSandbox.module.exports;

const jcz = [{ hotel: '捷中正', department: '特處', days: '', rule: '當日打單' }];
const sameDayRow = { hotel: '捷中正', department: '特處', days: [], rule: '當日打單' };
const nextRow = { hotel: '捷中正', department: '房務', days: [2, 4, 6], rule: '收件後的下一個收送日' };

// ---------- special-shipdate ----------
test('當日打單: the ship date is the office submission date, with the new label', () => {
    // 2026-12-12 is a Saturday.
    const ship = computeShipDate('捷中正', '2026-12-12', jcz);
    assert.equal(ship.shipDate, '2026-12-12');
    assert.equal(ship.shipRule, '收送日設定・特處・當日打單');
    assert.equal(ship.step, 1);
    assert.equal(shipDateLabel(ship.shipDate, ship.shipRule), '出貨單日期 12/12・收送日設定・特處・當日打單');
    assert.equal(isSameDayRule(' 當日 打單 '), true);
    assert.equal(isSameDayRule('收件後的下一個收送日'), false);
});

test('當日打單: weekdays are optional and ignored, even when today is not a listed delivery day', () => {
    const withDays = [{ hotel: '捷中正', department: '特處', days: '二四', rule: '當日打單' }];
    assert.equal(computeShipDate('捷中正', '2026-12-12', withDays).shipDate, '2026-12-12'); // Saturday
    assert.equal(computeShipDate('捷中正', '2026-12-14', withDays).shipDate, '2026-12-14'); // Monday
    const broken = [{ hotel: '捷中正', department: '特處', days: '亂寫', rule: '當日打單' }];
    assert.equal(computeShipDate('捷中正', '2026-12-12', broken).shipDate, '2026-12-12');
    const arrays = [{ hotel: '捷中正', department: '特處', days: [], rule: '當日打單' }];
    assert.equal(computeShipDate('捷中正', '2026-12-31', arrays).shipDate, '2026-12-31');
});

test('當日打單 keeps the 特處-row-first precedence', () => {
    // A 特處 same-day row beats another department's next-delivery row.
    assert.equal(computeShipDate('捷中正', '2026-12-12', [nextRow, sameDayRow]).shipDate, '2026-12-12');
    // A 特處 next-delivery row beats another department's same-day row.
    const special = { hotel: '捷中正', department: '特處', days: [2, 4, 6], rule: '收件後的下一個收送日' };
    const other = { hotel: '捷中正', department: '房務', days: [], rule: '當日打單' };
    const ship = computeShipDate('捷中正', '2026-12-12', [other, special]);
    assert.equal(ship.shipDate, '2026-12-15');
    assert.match(ship.shipRule, /特處・二四六・收件後的下一個收送日/);
    // With no 特處 row, the hotel's other row decides and the label names that department.
    const room = computeShipDate('捷中正', '2026-12-12', [other]);
    assert.equal(room.shipDate, '2026-12-12');
    assert.equal(room.shipRule, '收送日設定・房務・當日打單');
    assert.equal(room.step, 2);
});

test('rows without a rule, other hotels and legacy fallbacks are unchanged', () => {
    const plain = [{ hotel: '驛館', department: '特處', days: [2, 4, 6, 0], rule: '' }];
    assert.equal(computeShipDate('驛館', '2026-10-27', plain).shipDate, '2026-10-29');
    // 捷中正 without a row keeps the previous-day rule from the inventory page.
    assert.equal(computeShipDate('捷中正', '2026-12-12', []).shipDate, '2026-12-11');
    // A 當日打單 row for another hotel does not leak.
    assert.equal(computeShipDate('捷中正', '2026-12-12', [{ hotel: '好六', department: '特處', days: [], rule: '當日打單' }]).shipDate, '2026-12-11');
    // Rows with a rule the app does not know are still ignored (second-delivery-day is not applied to 特處).
    assert.equal(computeShipDate('捷中正', '2026-12-12', [{ hotel: '捷中正', department: '特處', days: [2], rule: '收件後第二個收送日' }]).shipDate, '2026-12-11');
});

// ---------- sendwash-core ----------
test('sendwash targetDate: 當日打單 uses the source date; other rules and fallbacks unchanged', () => {
    assert.equal(core.isSameDay('當日打單'), true);
    assert.equal(core.isSameDay(' 當日 打單'), true);
    assert.equal(core.isSameDay('收件後的下一個收送日'), false);
    assert.equal(core.deliveryStep('當日打單'), 0);
    assert.equal(core.targetDate('捷中正', '特處', '2026-12-12', [sameDayRow]), '2026-12-12');
    assert.equal(core.targetDate('捷中正', '特處', '2026-12-31', [{ ...sameDayRow, days: [2] }]), '2026-12-31');
    // Not the unrelated department and not the legacy previous-day rule for 捷中正.
    assert.equal(core.targetDate('捷中正', '房務', '2026-12-12', [sameDayRow]), '2026-12-11');
    assert.equal(core.targetDate('驛館', '特處', '2026-12-12', [{ hotel: '驛館', department: '特處', days: [2, 4, 6, 0], rule: '收件後的下一個收送日' }]), '2026-12-13');
    assert.throws(() => core.targetDate('驛館', '特處', '2026-12-12', [{ hotel: '驛館', department: '特處', days: [], rule: '收件後的下一個收送日' }]), /不完整/);
    assert.throws(() => core.targetDate('驛館', '特處', '2026-12-12', [{ hotel: '驛館', department: '特處', days: [2], rule: '亂寫' }]), /不完整/);
});

// ---------- inventory page ----------
function pageContext(schedules) {
    const html = read('index.html');
    const start = html.indexOf('        function normalizeScheduleName');
    const end = html.indexOf('        let hotelPress = null;', start);
    const context = vm.createContext({
        window: { SendwashCore: core }, document: {}, openBatchFor: () => null,
        deliverySchedules: schedules,
        todayHotels: O.TODAY_HOTELS, yesterdayHotels: O.YESTERDAY_HOTELS, xidasiDateLock: '', xidasiSelectedDate: '',
        hotelStructure: {}, activeBatchFor: () => null,
        getLocalDateString: d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),
    });
    vm.runInContext(html.slice(start, end), context);
    context.getDefaultDept = () => '房務';
    return context;
}

test('inventory page accepts a 當日打單 row without weekdays and still rejects bad rows', () => {
    const context = pageContext([]);
    const rows = context.validateDeliverySchedules([
        { hotel: '捷中正', department: '特處', days: '', rule: '當日打單' },
        { hotel: '驛館', department: '特處', days: '二、四、六、日', rule: '收件後的下一個收送日' },
    ]);
    assert.deepEqual(JSON.parse(JSON.stringify(rows[0])), { hotel: '捷中正', department: '特處', days: [], rule: '當日打單' });
    assert.deepEqual(JSON.parse(JSON.stringify(rows[1].days)).sort(), [0, 2, 4, 6]);
    assert.throws(() => context.validateDeliverySchedules([{ hotel: '驛館', department: '特處', days: '', rule: '收件後的下一個收送日' }]), /不完整或規則不支援/);
    assert.throws(() => context.validateDeliverySchedules([{ hotel: '驛館', department: '特處', days: '二', rule: '亂寫' }]), /不完整或規則不支援/);
    assert.throws(() => context.validateDeliverySchedules([sameDayRow, sameDayRow]), /重複/);
});

test('inventory page and shared library agree on 當日打單 and on the legacy hotels', () => {
    const schedules = [
        { hotel: '捷中正', department: '特處', days: [], rule: '當日打單' },
        { hotel: '好六', department: '特處', days: [], rule: '當日打單' },
        { hotel: '驛館', department: '特處', days: [2, 4, 6, 0], rule: '收件後的下一個收送日' },
        { hotel: '禾寓', department: '餐廳', days: [2, 3, 4, 5, 6, 0], rule: '收件後的下一個收送日' },
    ];
    const context = pageContext(schedules);
    for (const [base, department] of [['捷中正', '特處'], ['捷中正', '房務'], ['好六', '特處'], ['好六', '房務'], ['驛館', '特處'], ['驛館', '房務'], ['禾寓', '餐廳'], ['歐遊', '房務'], ['洲際', '房務']]) {
        const batch = O.batchFor(base, department, schedules);
        for (let i = 0; i < 10; i++) {
            const ref = O.addDays('2026-12-08', i);
            assert.equal(O.targetDate(batch, ref, schedules), context.getTargetDateStr(base, ref, batch.scheduleDepartment, true), base + ' ' + department + ' ' + ref);
        }
    }
    const batch = O.batchFor('捷中正', '特處', schedules);
    assert.equal(batch.id, '捷中正__特處');
    assert.equal(O.targetDate(batch, '2026-12-12', schedules), '2026-12-12');
    // Without the row 捷中正 would use the previous day.
    assert.equal(O.targetDate(O.batchFor('捷中正', '特處', []), '2026-12-12', []), '2026-12-11');
});

test('inventory open dates: a 當日打單 batch opens the day after the signed date, like the same-day hotels', () => {
    const schedules = [{ hotel: '捷中正', department: '特處', days: [], rule: '當日打單' }, { hotel: '好六', department: '特處', days: [1, 2, 3, 4, 5, 6, 0], rule: '收件後的下一個收送日' }];
    const batch = O.batchFor('捷中正', '特處', schedules);
    // Same answer as the legacy / next-day code gave, so functions that were not redeployed agree.
    assert.equal(O.nextOpenDate('2026-12-12', batch, schedules), '2026-12-13');
    assert.equal(O.advanceTarget('2026-12-12', batch, schedules, '2026-12-12'), '2026-12-13');
    assert.equal(O.advanceTarget('2026-12-08', batch, schedules, '2026-12-12'), '2026-12-12');
    assert.equal(O.nextDeliveryOnOrAfter('2026-12-12', batch, schedules), '2026-12-12');
    assert.equal(O.nextDeliveryOnOrAfter('2026-12-14', batch, [{ ...schedules[0], days: [2] }]), '2026-12-14');
    // Linking from the main batch still works and still uses the 特處 row.
    const main = O.batchFor('捷中正', '房務', schedules);
    assert.deepEqual(O.linkedBatches(main, schedules).map(b => b.id), ['捷中正__特處']);
    assert.equal(O.deliveryStep('當日打單'), 0);
    assert.equal(O.isSameDayRule('當日打單'), true);
    assert.equal(O.isSameDayRule('收件後的下一個收送日'), false);
    // The same-day hotels without a row are unchanged.
    assert.equal(O.targetDate(O.batchFor('歐遊', '房務', []), '2026-12-12', []), '2026-12-12');
});

// ---------- Apps Script copies in docs ----------
function sheetFrom(rows) {
    return { getSheetByName: name => name === '收送日設定' ? { getDataRange: () => ({ getDisplayValues: () => rows }) } : null };
}
for (const file of ['docs/hotellinen-apps-script.gs', 'docs/delivery-schedule-second-day.gs']) {
    test(file + ' reads 當日打單 with or without weekdays and keeps the old checks', () => {
        const run = new Function(read(file) + '\nreturn baiqiReadDeliverySchedules;')();
        const header = ['飯店', '部門', '固定收送日', '打單日期規則'];
        const ok = run(sheetFrom([header, ['捷中正', '特處', '', '當日打單'], ['驛館', '特處', '二、四、六、日', '收件後的下一個收送日'], ['洲際', '房務', '一、三', '當日 打單']]));
        assert.deepEqual(ok.map(r => r.rule), ['當日打單', '收件後的下一個收送日', '當日 打單']);
        assert.equal(ok[0].days, '');
        assert.throws(() => run(sheetFrom([header, ['驛館', '特處', '', '收件後的下一個收送日']])), /第 2 列未填完整/);
        assert.throws(() => run(sheetFrom([header, ['驛館', '', '二', '當日打單']])), /第 2 列未填完整/);
        assert.throws(() => run(sheetFrom([header, ['驛館', '特處', '二', '']])), /第 2 列未填完整/);
        assert.throws(() => run(sheetFrom([header, ['驛館', '特處', '二', '隨便']])), /第 2 列打單日期規則不支援/);
        assert.deepEqual(run(sheetFrom([header, ['', '', '', '']])), []);
    });
}

test('the rule dropdown helper lists the rules, keeps old values valid, and only touches the rule column', () => {
    const calls = [];
    const builder = { requireValueInList(list, dropdown) { calls.push(['list', list, dropdown]); return this; }, setAllowInvalid(v) { calls.push(['invalid', v]); return this; }, build() { return 'RULE'; } };
    const sheet = {
        getLastColumn: () => 4, getMaxRows: () => 100,
        getRange: (...args) => ({ getDisplayValues: () => [['飯店', '部門', '固定收送日', '打單日期規則']], setDataValidation: v => calls.push(['set', args, v]) }),
    };
    const apply = new Function('SpreadsheetApp', read('docs/delivery-schedule-second-day.gs') + '\nreturn baiqiApplyDeliveryRuleDropdown;')({ newDataValidation: () => builder });
    apply(sheet);
    assert.deepEqual(calls.find(c => c[0] === 'list')[1], ['收件後的下一個收送日', '收件後第二個收送日', '當日打單']);
    assert.deepEqual(calls.find(c => c[0] === 'invalid'), ['invalid', true]);
    assert.deepEqual(calls.find(c => c[0] === 'set')[1], [2, 4, 99, 1]);
});
