import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import '../lib/flower-branch.js';
import '../lib/inventory-open-date.js';

const O = globalThis.InventoryOpenDate;
const schedules = [
    { hotel: '驛館', department: '房務', days: [0, 5], rule: '收件後的下一個收送日' },
    { hotel: '驛館', department: '法餐', days: [2, 4, 6], rule: '收件後的下一個收送日' },
    { hotel: '洲際', department: '房務部', days: '一、三、五', rule: '收件後第二個收送日' },
];

test('one batch per physical hotel; listed non-room departments are their own batch', () => {
    assert.equal(O.batchFor('驛館', '房務', schedules).id, '驛館');
    assert.equal(O.batchFor('驛館', '餐廳', schedules).id, '驛館');
    assert.deepEqual(O.batchFor('驛館', '法餐', schedules), { id: '驛館__法餐', key: '驛館', department: '法餐', scheduleDepartment: '法餐' });
    assert.equal(O.batchFor('承億休閒', '房務', schedules).id, '承億');
    assert.equal(O.batchFor('日航休閒中心', '房務', schedules).id, '日航');
    assert.equal(O.batchFor('巨蛋一般', '一般處理', schedules).id, '巨蛋');
    assert.equal(O.batchFor('富野汽旅', '房務', schedules).id, '富野');
    assert.equal(O.batchFor('富野制服', '房務', schedules).id, '富野');
    assert.equal(O.batchFor(O.receiptBase('富野制服', '制服').base, '制服', schedules).id, '富野');
    assert.equal(O.batchFor(O.receiptBase('富野汽旅', '房務').base, O.receiptBase('富野汽旅', '房務').department, schedules).id, '富野');
    assert.equal(O.batchFor(O.receiptBase('巨蛋一般', '一般處理').base, '一般處理', schedules).id, '巨蛋');
    assert.equal(O.batchFor('花季A館', '房務', schedules).id, '花季A館');
    assert.equal(O.batchFor('花季C館', '房務', schedules).id, '花季C館');
    assert.equal(O.batchFor('喜達絲', '房務', schedules).id, '喜達絲');
});

test('H2O and 花季 uniforms are exempt; other uniforms are not', () => {
    assert.equal(O.batchFor('H2O', '制服', schedules), null);
    assert.equal(O.batchFor('花季A館', '制服', schedules), null);
    assert.equal(O.batchFor('花季', '制服', schedules), null);
    assert.equal(O.batchFor('富野', '制服', schedules).id, '富野');
});

test('雅樂十刻 has no fixed delivery and is not locked; 好六 and 花季 特處 follow the hotel signature', () => {
    assert.equal(O.batchFor('雅樂十刻', '房務', schedules), null);
    assert.equal(O.batchFor('雅樂廚苑', '房務', schedules), null);
    assert.equal(O.batchFor('雅樂廚苑', '餐廳', schedules), null);
    const rows = [{ hotel: '好六', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' },
        { hotel: '花季', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    assert.deepEqual(O.linkedBatches(O.batchFor('好六', '房務', rows), rows).map(b => b.id), ['好六__特處']);
    assert.deepEqual(O.linkedBatches(O.batchFor('花季', '餐廳', rows), rows).map(b => b.id), ['花季__特處']);
    assert.deepEqual(O.linkedBatches(O.batchFor('花季A館', '房務', rows), rows), []);
    const more = [...rows, { hotel: 'H2O', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' },
        { hotel: '驛館', department: '特處', days: [0, 2, 4, 6], rule: '收件後的下一個收送日' },
        { hotel: '捷中正', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    for (const hotel of ['H2O', '驛館', '捷中正'])
        assert.deepEqual(O.linkedBatches(O.batchFor(hotel, '房務', more), more).map(b => b.id), [`${hotel}__特處`]);
    // 驛館 法餐 keeps its own signature only.
    assert.deepEqual(O.linkedBatches(O.batchFor('驛館', '房務', schedules), schedules), []);
    assert.equal(O.linkedTo(O.batchFor('好六', '特處', rows)), '好六');
});

test('receipts map back to the inventory batch, including 花季 buildings', () => {
    assert.deepEqual(O.receiptBase('花季', 'A館 房務'), { base: '花季A館', department: '房務' });
    const r = O.receiptBase('驛館', '法餐');
    assert.equal(O.batchFor(r.base, r.department, schedules).id, '驛館__法餐');
});

test('喜達絲 opens the day after the signed receipt', () => {
    const b = O.batchFor('喜達絲', '房務', schedules);
    assert.equal(O.nextOpenDate('2026-12-01', b, schedules), '2026-12-02');
});

test('schedule decides the next date per batch', () => {
    // 2026-11-28 Sat. 驛館 房務 Fri/Sun → Sun 11/29; 法餐 Tue/Thu/Sat → Tue 12/1.
    assert.equal(O.nextOpenDate('2026-11-28', O.batchFor('驛館', '房務', schedules), schedules), '2026-11-29');
    assert.equal(O.nextOpenDate('2026-11-28', O.batchFor('驛館', '法餐', schedules), schedules), '2026-12-01');
    // Same-day hotels and default hotels move forward by one day.
    assert.equal(O.nextOpenDate('2026-12-01', O.batchFor('歐遊', '房務', []), []), '2026-12-02');
    assert.equal(O.nextOpenDate('2026-12-01', O.batchFor('禾寓', '房務', []), []), '2026-12-02');
});

test('signature appears → advance; repeated signature on the same date does not advance twice', () => {
    const state = { latestSignedReceiptDate: '2026-11-30', latestSignedReceiptId: 'a', openDate: '2026-12-02' };
    const patch = O.advancePatch(state, { id: 'b', date: '2026-12-02' }, '2026-12-04', 1, 'signature');
    assert.equal(patch.openDate, '2026-12-04');
    assert.equal(patch.lockedDate, '2026-12-04');
    assert.equal(patch.previousSignedReceiptDate, '2026-11-30');
    assert.equal(patch.openStartedAt, null);
    assert.equal(O.advancePatch({ ...state, ...patch }, { id: 'c', date: '2026-12-02' }, '2026-12-04', 2, 'signature'), null);
});

test('late signature of an older receipt keeps the current open date', () => {
    const state = { latestSignedReceiptDate: '2026-11-26', openDate: '2026-12-02', openStartedAt: 5 };
    const patch = O.advancePatch(state, { id: 'x', date: '2026-11-28' }, '2026-11-30', 1, 'signature');
    assert.equal(patch.openDate, '2026-12-02');
    assert.equal(patch.openStartedAt, 5);
});

test('an old sign page that already wrote the signed date still lets the cloud open the next batch', () => {
    const state = { latestSignedReceiptDate: '2026-12-02', latestSignedReceiptId: 'b', lockedDate: '', openDate: '2026-12-02',
        previousSignedReceiptDate: '2026-11-30', previousSignedReceiptId: 'a' };
    const patch = O.advancePatch(state, { id: 'b', date: '2026-12-02' }, '2026-12-04', 1, 'signature');
    assert.equal(patch.openDate, '2026-12-04');
    assert.equal(patch.previousSignedReceiptDate, '2026-11-30');
    assert.equal(O.advancePatch({ ...state, ...patch }, { id: 'c', date: '2026-12-02' }, '2026-12-04', 2, 'signature'), null);
    // A state without openDate (not yet initialized) only accepts receipts not older than the known signature.
    assert.equal(O.advancePatch({ latestSignedReceiptDate: '2026-12-02' }, { id: 'x', date: '2026-12-01' }, '2026-12-02', 1, 'signature'), null);
    assert.equal(O.advancePatch({ latestSignedReceiptDate: '2026-12-02' }, { id: 'y', date: '2026-12-02' }, '2026-12-04', 1, 'signature').openDate, '2026-12-04');
});

test('signature transitions', () => {
    assert.equal(O.signatureChange(null, { clientSig: 'u' }).type, 'signed');
    assert.equal(O.signatureChange({ driverSig: 'u' }, { driverSig: 'u', clientSig: 'v' }), null);
    assert.equal(O.signatureChange({ driverSig: 'u' }, null).type, 'removed');
    assert.equal(O.signatureChange({ driverSig: 'u' }, { driverSig: 'u', manualDeletedReceipt: true }).type, 'removed');
    assert.equal(O.signatureChange({}, { autoSigned: true }).type, 'signed');
    assert.equal(O.signatureChange({ autoSigned: true }, { autoSigned: true, items: [1] }), null);
    assert.equal(O.signatureChange({ clientSig: 'u' }, { clientSig: 'u', autoSigned: true }), null);
    assert.equal(O.signatureChange({ autoSigned: true }, { autoSigned: false }).type, 'removed');
    assert.equal(O.signatureChange({ items: [] }, { items: [1] }), null);
});

test('removing the latest signature reopens its date unless the next batch already started', () => {
    const state = { latestSignedReceiptDate: '2026-12-02', latestSignedReceiptId: 'b',
        previousSignedReceiptDate: '2026-11-30', previousSignedReceiptId: 'a', openDate: '2026-12-04' };
    const patch = O.revertPatch(state, { id: 'b', date: '2026-12-02' }, 1);
    assert.equal(patch.openDate, '2026-12-02');
    assert.equal(patch.latestSignedReceiptDate, '2026-11-30');
    assert.match(O.revertPatch({ ...state, openStartedAt: 9 }, { id: 'b', date: '2026-12-02' }, 1).review, /已有盤點數量/);
    assert.equal(O.revertPatch(state, { id: 'z', date: '2026-12-01' }, 1), null);
    assert.match(O.revertPatch({ ...state, previousSignedReceiptDate: '' }, { id: 'b', date: '2026-12-02' }, 1).review, /前一張/);
});

test('auto close two days after the receipt date at Taipei noon', () => {
    const at = Date.parse('2026-12-04T12:00:00+08:00');
    assert.equal(O.autoCloseDue('2026-12-02', at - 1), false);
    assert.equal(O.autoCloseDue('2026-12-02', at), true);
    assert.equal(O.closable({ date: '2026-12-02', items: [1] }, '2026-12-02'), true);
    assert.equal(O.closable({ date: '2026-12-02', items: [] }, '2026-12-02'), false);
    assert.equal(O.closable({ date: '2026-12-02', items: [1], manualDeletedReceipt: true }, '2026-12-02'), false);
});

test('inventory writes only to the open date', () => {
    assert.doesNotThrow(() => O.checkWrite({ openDate: '2026-12-02' }, '2026-12-02'));
    assert.throws(() => O.checkWrite({ openDate: '2026-12-02' }, '2026-12-01'), /只能填寫 2026-12-02/);
    assert.throws(() => O.checkWrite(null, '2026-12-01'), /尚未設定/);
});

test('an open date more than one day before today is expired; more than two days is stale', () => {
    assert.equal(O.taipeiToday(Date.parse('2026-12-05T16:30:00Z')), '2026-12-06');
    assert.equal(O.openDateExpired('2026-12-04', '2026-12-06'), true);
    assert.equal(O.openDateExpired('2026-12-05', '2026-12-06'), false);
    assert.equal(O.openDateExpired('2026-12-06', '2026-12-06'), false);
    assert.equal(O.openDateStale('2026-12-03', '2026-12-06'), true);
    assert.equal(O.openDateStale('2026-12-04', '2026-12-06'), false);
});

test('replacing an open date clears the first-count timestamp', () => {
    const patch = O.replaceOpenDatePatch('2026-12-08', 9, 'boss');
    assert.equal(patch.openDate, '2026-12-08');
    assert.equal(patch.lockedDate, '2026-12-08');
    assert.equal(patch.openStartedAt, null);
    assert.equal(patch.openSetBy, 'boss');
    assert.equal(patch.needsReview, '');
    assert.equal(Object.hasOwn(patch, 'latestSignedReceiptDate'), false);
});

test('a logistics line counts only when some quantity is not zero', () => {
    assert.equal(O.receiptHasPositiveItem({ items: [1] }), true);
    assert.equal(O.receiptHasPositiveItem({ items: [0] }), false);
    assert.equal(O.receiptHasPositiveItem({ items: [{ itemName: '桌巾', originalQty: '0', actualQty: '0' }] }), false);
    assert.equal(O.receiptHasPositiveItem({ items: [{ itemName: '桌巾', originalQty: '0', actualQty: '2' }] }), true);
    assert.equal(O.receiptHasPositiveItem({ items: [] }), false);
    assert.equal(O.inventoryHasQuantity({ item: '桌巾', count: '0', doubleCount: '' }), false);
    assert.equal(O.inventoryHasQuantity({ item: '桌巾', count: '0', doubleCount: '3' }), true);
    assert.equal(O.inventoryHasQuantity({ item: '_MANUAL_BORDER_', count: '1' }), false);
});

test('the next delivery date after today follows the schedule', () => {
    const rows = [{ hotel: '禾寓', department: '餐廳', days: [1, 3, 5], rule: '收件後的下一個收送日' }];
    // 2026-12-06 is Sunday. 禾寓 餐廳 is Mon/Wed/Fri, so the next receipt is Monday 12/7.
    assert.equal(O.nextOpenAfterToday('2026-12-06', O.batchFor('禾寓', '餐廳', rows), rows), '2026-12-07');
    assert.equal(O.nextOpenAfterToday('2026-12-06', O.batchFor('禾寓', '房務', []), []), '2026-12-07');
});

test('a delivery day on or after today follows the schedule and skips days that are not listed', () => {
    // Every day except Monday. The customer name is only test data; the days come from the schedule.
    const rows = [{ hotel: '每日館', department: '房務', days: [0, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    const batch = O.batchFor('每日館', '房務', rows);
    assert.equal(O.nextDeliveryOnOrAfter('2026-12-06', batch, rows), '2026-12-06');
    assert.equal(O.nextDeliveryOnOrAfter('2026-12-07', batch, rows), '2026-12-08');
    // 12/4 is Friday. The next listed day is Saturday 12/5, which is already past on Sunday, so the open date is Sunday.
    assert.equal(O.advanceTarget('2026-12-04', batch, rows, '2026-12-06'), '2026-12-06');
    assert.equal(O.advanceTarget('2026-12-04', batch, rows, '2026-12-07'), '2026-12-08');
    assert.equal(O.advanceTarget('2026-12-06', batch, rows, '2026-12-06'), '2026-12-08');
});

test('batches with no inventory department are omitted from the boss list', () => {
    const schedules = [
        { hotel: '禾寓', department: '餐廳', days: [1, 3, 5], rule: '收件後的下一個收送日' },
        { hotel: '鼎王-七賢店', department: '餐廳', days: [1], rule: '收件後的下一個收送日' },
        { hotel: '驛館', department: '法餐', days: [2, 4, 6], rule: '收件後的下一個收送日' },
        { hotel: '好六', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' },
        { hotel: '捷中正', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' },
    ];
    const items = [
        { hotel: '禾寓 餐廳', baseName: '禾寓', deptName: '餐廳', item: '桌巾' },
        { hotel: '富野汽旅 房務', baseName: '富野汽旅', deptName: '房務', item: '床單' },
        { hotel: '富野 房務', baseName: '富野', deptName: '房務', item: '床單' },
        { hotel: '鼎王-七賢店 餐廳', baseName: '鼎王-七賢店', deptName: '餐廳', item: '巾' },
        { hotel: '花季Ａ館 房務', baseName: '花季Ａ館', deptName: '房務', item: '巾' },
        { hotel: 'H2O 房務', baseName: 'H2O', deptName: '房務', item: '巾' },
        { hotel: '好六 房務', baseName: '好六', deptName: '房務', item: '巾' },
        { hotel: '好六 特處', baseName: '好六', deptName: '特處', item: '巾' },
        { hotel: '花季 餐廳', baseName: '花季', deptName: '餐廳', item: '巾' },
        { hotel: '捷中正 房務', baseName: '捷中正', deptName: '房務', item: '巾' },
        { hotel: '驛館 房務', baseName: '驛館', deptName: '房務', item: '巾' },
        { hotel: '驛館 法餐', baseName: '驛館', deptName: '法餐', item: '巾' },
    ];
    const rows = O.describeOpenDateBatches(items, schedules, {
        '禾寓': { openDate: '2026-12-04', key: '禾寓', department: '' },
        '禾寓__餐廳': { openDate: '2026-12-08', key: '禾寓', department: '餐廳' },
        '富野': { openDate: '2026-12-05', key: '富野', department: '' },
        '富野汽旅': { openDate: '2026-12-01', key: '富野汽旅', department: '' },
        '鼎王': { openDate: '2026-12-01', key: '鼎王', department: '' },
        '鼎王-七賢店__餐廳': { openDate: '2026-12-05', key: '鼎王-七賢店', department: '餐廳' },
        '花季Ａ館': { openDate: '2026-12-02', key: '花季Ａ館', department: '' },
        '捷中正__特處': { openDate: '2026-12-03', key: '捷中正', department: '特處' },
        '林森': { openDate: '2026-12-01', key: '林森', department: '' },
        '福客來': { openDate: '2026-12-01', key: '福客來', department: '' },
        '高廬': { openDate: '2026-12-01', key: '高廬', department: '' },
        '建工': { openDate: '2026-12-01', key: '建工', department: '' },
        '禾鮮': { openDate: '2026-12-01', key: '禾鮮', department: '' },
    });
    const byId = id => rows.find(row => row.batch.id === id);
    for (const id of ['禾寓', '富野汽旅', '鼎王', '捷中正__特處', '林森', '福客來', '高廬', '建工', '禾鮮'])
        assert.equal(byId(id), undefined, id);
    assert.equal(rows.some(row => /沒有盤點部門/.test(JSON.stringify(row))), false);
    assert.equal(byId('禾寓__餐廳').editable, true);
    assert.equal(byId('禾寓__餐廳').entry.openDate, '2026-12-08');
    assert.deepEqual(byId('禾寓__餐廳').hotels, ['禾寓 餐廳']);
    assert.equal(byId('富野').editable, true);
    assert.ok(byId('富野').hotels.includes('富野汽旅 房務'));
    assert.equal(O.key('富野汽旅'), '富野');
    assert.equal(byId('鼎王-七賢店__餐廳').editable, true);
    assert.equal(rows.filter(row => O.norm(row.batch.id) === '花季A館').length, 1);
    assert.equal(byId('花季A館').editable, true);
    assert.equal(byId('花季A館').entry.openDate, '2026-12-02');
    for (const id of ['H2O', '好六', '好六__特處', '花季', '捷中正', '驛館', '驛館__法餐'])
        assert.equal(byId(id).editable, true, id);
    // Hiding 捷中正__特處 does not change the signature link or its own delivery days.
    assert.deepEqual(O.linkedBatches(O.batchFor('捷中正', '房務', schedules), schedules).map(batch => batch.id), ['捷中正__特處']);
});

test('the field date control shows the expired notice and still locks the picker', () => {
    const html = fs.readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    const start = html.indexOf('        function openBatchFor');
    const end = html.indexOf('        const canvas = document.getElementById', start);
    const picker = { disabled: false, title: '' };
    const hint = { hidden: true, className: '', textContent: '' };
    const noPickup = { hidden: true };
    const messages = [];
    const context = vm.createContext({
        InventoryOpenDate: O,
        deliverySchedules: [{ hotel: '禾寓', department: '餐廳', days: [1, 3, 5], rule: '收件後的下一個收送日' }],
        currentBaseHotel: '禾寓',
        currentDept: '餐廳',
        openDates: { '禾寓__餐廳': { openDate: '2020-01-01' } },
        openDatesReady: true,
        document: { getElementById: id => id === 'datePicker' ? picker : id === 'noPickupBtn' ? noPickup : hint },
        showMessage: text => messages.push(text),
    });
    vm.runInContext(html.slice(start, end), context);
    context.updateXidasiDateControl();
    assert.equal(picker.disabled, true);
    assert.equal(hint.hidden, false);
    assert.equal(noPickup.hidden, false);
    assert.equal(hint.textContent, '此日期已過期，請聯絡老闆');
    assert.match(hint.className, /text-red-700/);
    context.notifyExpiredOpenDate();
    assert.deepEqual(messages, ['此日期已過期，請聯絡老闆']);
    const today = O.taipeiToday();
    context.openDates['禾寓__餐廳'].openDate = today;
    context.updateXidasiDateControl();
    assert.equal(picker.disabled, true);
    assert.match(hint.textContent, /現場不能更改/);
    assert.equal(hint.textContent.includes('此日期已過期'), false);
    context.openDates['禾寓__餐廳'].openDate = O.addDays(today, -1);
    context.updateXidasiDateControl();
    assert.equal(hint.textContent.includes('此日期已過期'), false);
    context.currentBaseHotel = '';
    context.updateXidasiDateControl();
    assert.equal(picker.disabled, false);
    assert.equal(hint.hidden, true);
    assert.equal(noPickup.hidden, true);
    assert.equal(hint.textContent, '');
});

test('boss page and field page use the shared open-date guards', () => {
    const boss = fs.readFileSync(new URL('../../../boss_admin.html', import.meta.url), 'utf8');
    const field = fs.readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    assert.match(boss, /describeOpenDateBatches/);
    assert.match(boss, /replaceOpenDatePatch/);
    assert.match(boss, /if \(oldDate === newDate\) delete patch.openStartedAt/);
    assert.equal(boss.includes('沒有盤點部門（只有物流單，可忽略）'), false);
    assert.equal(boss.includes('不可更改'), false);
    assert.match(field, /此日期已過期，請聯絡老闆/);
    assert.match(field, /InventoryOpenDate\.openDateExpired/);
    assert.match(field, /notifyExpiredOpenDate\(\)/);
    assert.match(field, /inventoryOpenDateCatchUp/);
    assert.match(field, /requestExpiredCatchUp\(\)/);
});

test('targetDate matches the inventory page schedule calculation', () => {
    const html = fs.readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    const start = html.indexOf('        function normalizeScheduleName');
    const end = html.indexOf('        let hotelPress = null;', start);
    const context = vm.createContext({
        window: { SendwashCore: { deliveryStep: O.deliveryStep, isSameDay: O.isSameDayRule } }, document: {}, openBatchFor: () => null,
        deliverySchedules: schedules.map(r => ({ ...r, days: O.parseDays(r.days) })),
        todayHotels: O.TODAY_HOTELS, yesterdayHotels: O.YESTERDAY_HOTELS, xidasiDateLock: '', xidasiSelectedDate: '',
        hotelStructure: {}, activeBatchFor: () => null,
        getLocalDateString: d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    });
    vm.runInContext(html.slice(start, end), context);
    context.getDefaultDept = () => '房務';
    for (const [base, department] of [['驛館', '房務'], ['驛館', '法餐'], ['洲際', '房務'], ['歐遊', '房務'], ['捷中正', '房務'], ['禾寓', '房務'], ['喜達絲', '房務']]) {
        const batch = O.batchFor(base, department, schedules);
        for (let i = 0; i < 14; i++) {
            const ref = O.addDays('2026-11-25', i);
            assert.equal(O.targetDate(batch, ref, schedules), context.getTargetDateStr(base, ref, batch.scheduleDepartment, true), `${base} ${department} ${ref}`);
        }
    }
});

test('no-pickup helpers: patch, empty-sheet timing, quantity and data checks', () => {
    const patch = O.noPickupPatch({ latestSignedReceiptDate: '2026-12-09', openStartedAt: 7 }, '2026-12-12', '2026-12-13', 99);
    assert.equal(patch.openDate, '2026-12-13');
    assert.equal(patch.lockedDate, '2026-12-13');
    assert.equal(patch.noPickupDate, '2026-12-12');
    assert.equal(patch.noPickupAt, 99);
    assert.equal(patch.openStartedAt, null);
    assert.equal(patch.openSetBy, 'no-pickup');
    assert.equal('latestSignedReceiptDate' in patch, false);
    assert.throws(() => O.noPickupPatch({}, '2026-12-12', '2026-12-12', 1));
    assert.equal(O.summaryEntry({ openDate: '2026-12-13', noPickupDate: '2026-12-12' }, { key: '禾寓', department: '餐廳' }).noPickupDate, '2026-12-12');
    assert.equal(O.summaryEntry({ openDate: '2026-12-13' }, { key: '禾寓', department: '' }).noPickupDate, '');

    const after = Date.parse('2026-12-12T12:00:00+08:00'), before = Date.parse('2026-12-12T11:59:00+08:00');
    assert.equal(O.emptySheetDue('2026-12-11', '禾寓', after), true);
    assert.equal(O.emptySheetDue('2026-12-11', '禾寓', before), false);
    assert.equal(O.emptySheetDue('2026-12-12', '禾寓', after), false);
    assert.equal(O.emptySheetDue('2026-12-10', '禾寓', after), false);
    assert.equal(O.emptySheetDue('2026-12-11', '捷中正', after), false);

    assert.equal(O.sheetIsEmpty([]), true);
    assert.equal(O.sheetIsEmpty([{ item: 'a', count: '', doubleCount: '0' }, { item: 'b', count: '0' }, { item: '_MANUAL_BORDER_', count: '9' }]), true);
    assert.equal(O.sheetIsEmpty([{ item: 'a', count: '0', doubleCount: '2' }]), false);
    assert.equal(O.sheetIsEmpty([{ item: 'a', count: 'abc' }]), false);

    assert.equal(O.recordHasData(null), false);
    assert.equal(O.recordHasData({ item: 'a', count: '', doubleCount: '0' }), false);
    assert.equal(O.recordHasData({ item: 'a', count: '3' }), true);
    assert.equal(O.recordHasData({ item: 'a', doubleCount: '0', doubleSignature: 'https://x' }), true);
    assert.equal(O.recordHasData({ item: 'a', count: '', note: '少一件' }), true);
});

test('no-pickup next date uses the existing schedule: daily customers skip Monday and stay one day ahead', () => {
    const daily = [{ hotel: '禾寓', department: '餐廳', days: [2, 3, 4, 5, 6, 0], rule: '收件後的下一個收送日' }];
    const batch = O.batchFor('禾寓', '餐廳', daily);
    assert.equal(O.advanceTarget('2026-12-12', batch, daily, '2026-12-12'), '2026-12-13');
    assert.equal(O.advanceTarget('2026-12-13', batch, daily, '2026-12-12'), '2026-12-15');
    assert.equal(O.advanceTarget('2026-12-10', batch, daily, '2026-12-12'), '2026-12-12');
});

test('H2O 只看司機簽名；其他飯店任何一方簽名都算', () => {
    const h2o = O.batchFor('H2O', '中餐', []);
    const other = O.batchFor('洲際', '房務', []);
    assert.equal(O.signedFor({ clientSig: 'x' }, h2o), false);
    assert.equal(O.signedFor({ driverSig: 'y' }, h2o), true);
    assert.equal(O.signedFor({ clientSig: 'x' }, other), true);
    assert.equal(O.signatureChange(null, { clientSig: 'x' }, h2o), null);
    assert.equal(O.signatureChange({ clientSig: 'x' }, { clientSig: 'x', driverSig: 'y' }, h2o).type, 'signed');
    assert.equal(O.signatureChange({ clientSig: 'x', driverSig: 'y' }, { clientSig: 'x' }, h2o).type, 'removed');
    assert.equal(O.batchFor('H2O', '制服', []), null);
});
