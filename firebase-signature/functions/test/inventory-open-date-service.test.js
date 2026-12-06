import test from 'node:test';
import assert from 'node:assert/strict';
import { handleReceiptWrite, runAutoClose, resetScheduleCache } from '../lib/inventory-open-date-service.js';

const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(a, b) {
    const out = { ...(a || {}) };
    for (const [k, v] of Object.entries(b)) out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : v;
    return out;
}
function fakeDb(seed) {
    const store = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
    let reads = 0;
    const snap = (path, id) => ({ id, exists: store.has(path), data: () => structuredClone(store.get(path)) });
    const docRef = (col, id) => ({ path: `${col}/${id}`, id, get: async () => { reads++; return snap(`${col}/${id}`, id); } });
    const db = {
        collection: col => ({
            doc: id => docRef(col, id),
            where: (field, op, value) => ({
                get: async () => {
                    const docs = [...store.entries()].filter(([p, d]) => p.startsWith(col + '/') && d[field] === value)
                        .map(([p]) => snap(p, p.slice(col.length + 1)));
                    reads += Math.max(1, docs.length);
                    return { docs };
                },
            }),
        }),
        runTransaction: async fn => {
            const writes = [];
            const result = await fn({
                get: ref => ref.get(),
                set: (ref, data, opt) => writes.push([ref.path, data, opt]),
                delete: ref => writes.push([ref.path, null, { delete: true }]),
            });
            for (const [p, data, opt] of writes) {
                if (opt?.delete) store.delete(p);
                else store.set(p, opt?.merge ? deepMerge(store.get(p), data) : data);
            }
            return result;
        },
    };
    return { db, store, reads: () => reads };
}
const schedules = [{ hotel: '驛館', department: '法餐', days: [2, 4, 6], rule: '收件後的下一個收送日' }];
const base = () => ({ 'inventory_config/master_template': { deliverySchedules: schedules } });

test('a hotel signature opens the next date in state and summary; non-signature writes read nothing', async () => {
    resetScheduleCache();
    const f = fakeDb({ ...base(), 'inventory_batch_states/喜達絲': { latestSignedReceiptDate: '2026-11-30', openDate: '2026-12-01' } });
    const receipt = { date: '2026-12-01', hotelKeyword: '喜達絲', deptName: '房務', items: [1] };
    assert.equal((await handleReceiptWrite({ db: f.db, id: 'r1', before: receipt, after: { ...receipt, items: [2] } })).reason, 'no-signature-change');
    assert.equal(f.reads(), 0);
    const result = await handleReceiptWrite({ db: f.db, id: 'r1', before: receipt, after: { ...receipt, driverSig: 'u' }, now: 1 });
    assert.equal(result.openDate, '2026-12-02');
    assert.equal(f.store.get('inventory_batch_states/喜達絲').openDate, '2026-12-02');
    assert.equal(f.store.get('inventory_config/open_dates').batches['喜達絲'].openDate, '2026-12-02');
    // The hotel signing after the driver does not advance again.
    const again = await handleReceiptWrite({ db: f.db, id: 'r1', before: { ...receipt, driverSig: 'u' }, after: { ...receipt, driverSig: 'u', clientSig: 'v' } });
    assert.equal(again.reason, 'no-signature-change');
});

test('驛館 法餐 advances only its own batch', async () => {
    resetScheduleCache();
    const f = fakeDb(base());
    const receipt = { date: '2026-11-28', hotelKeyword: '驛館', deptName: '法餐', items: [1] };
    await handleReceiptWrite({ db: f.db, id: 'r', before: null, after: { ...receipt, clientSig: 'u' }, now: 1 });
    assert.equal(f.store.get('inventory_config/open_dates').batches['驛館__法餐'].openDate, '2026-12-01');
    assert.equal(f.store.has('inventory_batch_states/驛館'), false);
});

test('uniform exemptions do not touch any batch', async () => {
    resetScheduleCache();
    const f = fakeDb(base());
    const r = await handleReceiptWrite({ db: f.db, id: 'u', before: null, after: { date: '2026-12-01', hotelKeyword: 'H2O', deptName: '制服', driverSig: 'x' } });
    assert.equal(r.reason, 'exempt');
});

test('deleting the signed receipt reopens its date unless another department still signed it', async () => {
    resetScheduleCache();
    const signedRoom = { date: '2026-12-02', hotelKeyword: '洲際', deptName: '房務', clientSig: 'a' };
    const signedRest = { date: '2026-12-02', hotelKeyword: '洲際', deptName: '餐廳', driverSig: 'b' };
    const state = { latestSignedReceiptDate: '2026-12-02', latestSignedReceiptId: 'room',
        previousSignedReceiptDate: '2026-11-30', previousSignedReceiptId: 'old', openDate: '2026-12-03' };
    let f = fakeDb({ ...base(), 'inventory_batch_states/洲際': state, 'logistics_records/rest': signedRest });
    let r = await handleReceiptWrite({ db: f.db, id: 'room', before: signedRoom, after: null });
    assert.equal(r.reason, 'same-day-signature');
    f = fakeDb({ ...base(), 'inventory_batch_states/洲際': state });
    r = await handleReceiptWrite({ db: f.db, id: 'room', before: signedRoom, after: null, now: 2 });
    assert.equal(r.openDate, '2026-12-02');
    assert.equal(f.store.get('inventory_config/open_dates').batches['洲際'].latestSignedReceiptDate, '2026-11-30');
});

test('daily auto close advances only due batches that have an unsigned receipt with items', async () => {
    resetScheduleCache();
    const f = fakeDb({ ...base(),
        'inventory_config/open_dates': { batches: {
            禾寓: { openDate: '2026-12-01', key: '禾寓', department: '' },
            洲際: { openDate: '2026-12-01', key: '洲際', department: '' },
            歐遊: { openDate: '2026-12-03', key: '歐遊', department: '' } } },
        'inventory_batch_states/禾寓': { latestSignedReceiptDate: '2026-11-29', openDate: '2026-12-01' },
        'logistics_records/2026-12-01_禾寓_房務': { date: '2026-12-01', hotelKeyword: '禾寓', deptName: '房務', items: [1] },
    });
    const now = Date.parse('2026-12-03T12:05:00+08:00');
    const result = await runAutoClose({ db: f.db, now });
    assert.deepEqual(result.closed.map(r => r.batch), ['禾寓']);
    assert.equal(f.store.get('inventory_batch_states/禾寓').latestCloseReason, 'automatic');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓'].openDate, '2026-12-02');
    assert.equal(f.store.get('inventory_config/open_dates').batches['洲際'].openDate, '2026-12-01');
});

test('好六 signature also opens 好六 特處 on its own schedule, and removing it reverts both', async () => {
    resetScheduleCache();
    const rows = [{ hotel: '好六', department: '特處', days: [0, 1, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    const f = fakeDb({ 'inventory_config/master_template': { deliverySchedules: rows },
        'inventory_batch_states/好六': { latestSignedReceiptDate: '2026-12-01', latestSignedReceiptId: 'p', openDate: '2026-12-02' },
        'inventory_batch_states/好六__特處': { latestSignedReceiptDate: '2026-12-01', latestSignedReceiptId: 'p', openDate: '2026-12-02' } });
    const receipt = { date: '2026-12-02', hotelKeyword: '好六', deptName: '房務', items: [1] };
    const result = await handleReceiptWrite({ db: f.db, id: 'r', before: receipt, after: { ...receipt, clientSig: 'x' }, now: 1 });
    // 好六 is a same-day hotel; 特處 delivers daily after receipt.
    assert.equal(result.openDate, '2026-12-03');
    assert.equal(f.store.get('inventory_config/open_dates').batches['好六__特處'].openDate, '2026-12-03');
    await handleReceiptWrite({ db: f.db, id: 'r', before: { ...receipt, clientSig: 'x' }, after: null, now: 2 });
    assert.equal(f.store.get('inventory_config/open_dates').batches['好六'].openDate, '2026-12-02');
    assert.equal(f.store.get('inventory_config/open_dates').batches['好六__特處'].openDate, '2026-12-02');
});

const quiet = { info() {}, error() {} };
const heyuSchedule = [{ hotel: '禾寓', department: '餐廳', days: [1, 3, 5], rule: '收件後的下一個收送日' }];
const heyuItem = { hotel: '禾寓 餐廳', baseName: '禾寓', deptName: '餐廳', item: '桌巾' };
const noon = Date.parse('2026-12-06T12:05:00+08:00');

test('a stale open date with only zero counts moves to the next delivery day after today', async () => {
    resetScheduleCache();
    const f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: {
            '禾寓': { openDate: '2026-12-01', key: '禾寓', department: '' },
            '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' },
        } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03', openStartedAt: 12345, latestSignedReceiptDate: '2026-12-01' },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: '0' },
        'inventory_records/2026-12-03_禾寓 餐廳__MANUAL_BORDER_': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '_MANUAL_BORDER_', count: '1' },
        'logistics_records/2026-12-03_禾寓_餐廳': {
            date: '2026-12-03', hotelKeyword: '禾寓', deptName: '餐廳', items: [{ itemName: '桌巾', originalQty: '0', actualQty: '0' }],
        },
    });
    const result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced.map(row => row.batch), ['禾寓__餐廳']);
    assert.equal(result.failures.length, 0);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, null);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').latestSignedReceiptDate, '2026-12-01');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openSetBy, 'automatic-empty');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓'].openDate, '2026-12-01');
    assert.equal(f.store.has('inventory_records/2026-12-03_禾寓 餐廳_桌巾'), false);
    assert.equal(f.store.get('inventory_records/2026-12-07_禾寓 餐廳_桌巾').count, '0');
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳__MANUAL_BORDER_').item, '_MANUAL_BORDER_');
    assert.equal(f.store.has('logistics_records/2026-12-03_禾寓_餐廳'), false);
    assert.equal(f.store.get('logistics_records/2026-12-07_禾寓_餐廳').items[0].originalQty, '0');
    assert.ok(result.skipped.some(row => row.batch === '禾寓' && row.reason === 'no-inventory-department'));
});

test('zero-only advance does not run for a date only two days old, a non-zero count, or a receipt with quantity', async () => {
    resetScheduleCache();
    let f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-04', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-04', openStartedAt: 5 },
        'inventory_records/2026-12-04_禾寓 餐廳_桌巾': { date: '2026-12-04', hotel: '禾寓 餐廳', item: '桌巾', count: 0 },
    });
    let result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced, []);
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-04');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, 5);

    resetScheduleCache();
    f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03', openStartedAt: 5 },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: '4' },
    });
    result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced, []);
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-03');
    assert.equal(f.store.has('inventory_records/2026-12-03_禾寓 餐廳_桌巾'), true);
    assert.ok(result.skipped.some(row => row.reason === 'has-quantity'));

    resetScheduleCache();
    f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03' },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: '0' },
        'logistics_records/2026-12-03_禾寓_餐廳': {
            date: '2026-12-03', hotelKeyword: '禾寓', deptName: '餐廳', items: [{ itemName: '桌巾', originalQty: 2 }],
        },
    });
    result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced, []);
    assert.equal(result.closed[0].batch, '禾寓__餐廳');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-04');
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳_桌巾').date, '2026-12-03');
});

test('full keys stay separate: 富野汽旅 inventory follows 富野, and 鼎王 does not take 鼎王-七賢店', async () => {
    resetScheduleCache();
    const schedules = [
        { hotel: '鼎王-七賢店', department: '餐廳', days: [1, 3, 5], rule: '收件後的下一個收送日' },
    ];
    const items = [
        { hotel: '富野汽旅 房務', baseName: '富野汽旅', deptName: '房務', item: '床單' },
        { hotel: '鼎王-七賢店 餐廳', baseName: '鼎王-七賢店', deptName: '餐廳', item: '巾' },
    ];
    const f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: schedules, items },
        'inventory_config/open_dates': { batches: {
            '富野': { openDate: '2026-12-03', key: '富野', department: '' },
            '富野汽旅': { openDate: '2026-12-01', key: '富野汽旅', department: '' },
            '鼎王': { openDate: '2026-12-01', key: '鼎王', department: '' },
            '鼎王-七賢店__餐廳': { openDate: '2026-12-03', key: '鼎王-七賢店', department: '餐廳' },
        } },
        'inventory_batch_states/富野': { openDate: '2026-12-03', openStartedAt: 8 },
        'inventory_batch_states/鼎王-七賢店__餐廳': { openDate: '2026-12-03', openStartedAt: 8 },
        'inventory_records/2026-12-03_富野汽旅 房務_床單': { date: '2026-12-03', hotel: '富野汽旅 房務', item: '床單', count: 0 },
        'inventory_records/2026-12-03_鼎王-七賢店 餐廳_巾': { date: '2026-12-03', hotel: '鼎王-七賢店 餐廳', item: '巾', count: 0 },
        'inventory_records/2026-12-03_鼎王 房務_巾': { date: '2026-12-03', hotel: '鼎王 房務', item: '巾', count: 9 },
    });
    const result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced.map(row => row.batch).sort(), ['富野', '鼎王-七賢店__餐廳']);
    assert.equal(f.store.get('inventory_config/open_dates').batches['富野'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_config/open_dates').batches['富野汽旅'].openDate, '2026-12-01');
    assert.equal(f.store.get('inventory_config/open_dates').batches['鼎王'].openDate, '2026-12-01');
    assert.equal(f.store.get('inventory_config/open_dates').batches['鼎王-七賢店__餐廳'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_records/2026-12-07_富野汽旅 房務_床單').count, 0);
    assert.equal(f.store.get('inventory_records/2026-12-07_鼎王-七賢店 餐廳_巾').count, 0);
    assert.equal(f.store.get('inventory_records/2026-12-03_鼎王 房務_巾').count, 9);
    assert.equal(f.store.get('inventory_batch_states/富野').openStartedAt, null);
});

test('a full-width hall key is the same batch and does not advance twice', async () => {
    resetScheduleCache();
    const f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: [], items: [
            { hotel: '花季Ａ館 房務', baseName: '花季Ａ館', deptName: '房務', item: '床單' },
        ] },
        'inventory_config/open_dates': { batches: {
            '花季Ａ館': { openDate: '2026-12-03', key: '花季Ａ館', department: '' },
        } },
        'inventory_records/2026-12-03_花季Ａ館 房務_床單': { date: '2026-12-03', hotel: '花季Ａ館 房務', item: '床單', count: '0' },
    });
    const result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced.map(row => row.batch), ['花季A館']);
    assert.equal(f.store.get('inventory_config/open_dates').batches['花季A館'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_records/2026-12-07_花季Ａ館 房務_床單').count, '0');
});

test('a signed empty receipt or a conflicting destination is left for the boss', async () => {
    resetScheduleCache();
    let f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03' },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: 0 },
        'logistics_records/2026-12-03_禾寓_餐廳': { date: '2026-12-03', hotelKeyword: '禾寓', deptName: '餐廳', items: [], driverSig: 'signed' },
    });
    let result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced, []);
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-03');
    assert.ok(result.skipped.some(row => row.reason === 'signed-receipt'));

    resetScheduleCache();
    f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03', openStartedAt: 4 },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: 0 },
        'inventory_records/2026-12-07_禾寓 餐廳_桌巾': { date: '2026-12-07', hotel: '禾寓 餐廳', item: '桌巾', count: 6 },
    });
    result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.emptyAdvanced, []);
    assert.equal(result.failures.length, 0);
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳_桌巾').count, 0);
    assert.equal(f.store.get('inventory_records/2026-12-07_禾寓 餐廳_桌巾').count, 6);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, 4);
    assert.ok(result.skipped.some(row => row.reason === 'destination-inventory'));
});
