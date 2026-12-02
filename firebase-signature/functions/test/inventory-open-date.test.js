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

test('targetDate matches the inventory page schedule calculation', () => {
    const html = fs.readFileSync(new URL('../../../index.html', import.meta.url), 'utf8');
    const start = html.indexOf('        function normalizeScheduleName');
    const end = html.indexOf('        let hotelPress = null;', start);
    const context = vm.createContext({
        window: { SendwashCore: { deliveryStep: O.deliveryStep } }, document: {}, openBatchFor: () => null,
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
