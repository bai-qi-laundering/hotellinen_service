import test from 'node:test';
import assert from 'node:assert/strict';
import { catchUpExpiredOpenDate, handleReceiptWrite, runAutoClose, resetScheduleCache } from '../lib/inventory-open-date-service.js';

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
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓'].openDate, '2026-12-03');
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

test('an expired open date moves to the next delivery day on or after today and leaves its records', async () => {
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
    assert.deepEqual(result.expiredAdvanced.map(row => row.batch), ['禾寓__餐廳']);
    assert.equal(result.failures.length, 0);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, null);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').latestSignedReceiptDate, '2026-12-01');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openSetBy, 'automatic-expired');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓'].openDate, '2026-12-01');
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳_桌巾').count, '0');
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳__MANUAL_BORDER_').item, '_MANUAL_BORDER_');
    assert.equal(f.store.get('logistics_records/2026-12-03_禾寓_餐廳').items[0].originalQty, '0');
    assert.equal(f.store.has('inventory_records/2026-12-07_禾寓 餐廳_桌巾'), false);
    assert.equal(f.store.has('logistics_records/2026-12-07_禾寓_餐廳'), false);
    assert.ok(result.skipped.some(row => row.batch === '禾寓' && row.reason === 'no-inventory-department'));
});

test('yesterday stays put, and a filled date more than one day old still opens without moving counts', async () => {
    resetScheduleCache();
    let f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-05', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-05', openStartedAt: 5 },
        'inventory_records/2026-12-05_禾寓 餐廳_桌巾': { date: '2026-12-05', hotel: '禾寓 餐廳', item: '桌巾', count: 4 },
    });
    let result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.expiredAdvanced, []);
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-05');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, 5);

    resetScheduleCache();
    f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-04', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-04', openStartedAt: 5, latestSignedReceiptDate: '2026-12-02' },
        'inventory_records/2026-12-04_禾寓 餐廳_桌巾': { date: '2026-12-04', hotel: '禾寓 餐廳', item: '桌巾', count: '4' },
        'logistics_records/2026-12-04_禾寓_餐廳': {
            date: '2026-12-04', hotelKeyword: '禾寓', deptName: '餐廳', items: [{ itemName: '桌巾', originalQty: 4, actualQty: 4 }],
        },
    });
    result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.expiredAdvanced.map(row => row.batch), ['禾寓__餐廳']);
    assert.deepEqual(result.closed, []);
    assert.equal(f.store.get('inventory_config/open_dates').batches['禾寓__餐廳'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_records/2026-12-04_禾寓 餐廳_桌巾').count, '4');
    assert.equal(f.store.get('logistics_records/2026-12-04_禾寓_餐廳').items[0].actualQty, 4);
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').latestSignedReceiptDate, '2026-12-02');
    assert.equal(f.store.has('inventory_records/2026-12-07_禾寓 餐廳_桌巾'), false);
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
    assert.deepEqual(result.expiredAdvanced.map(row => row.batch).sort(), ['富野', '鼎王-七賢店__餐廳']);
    assert.equal(f.store.get('inventory_config/open_dates').batches['富野'].openDate, '2026-12-06');
    assert.equal(f.store.get('inventory_config/open_dates').batches['富野汽旅'].openDate, '2026-12-01');
    assert.equal(f.store.get('inventory_config/open_dates').batches['鼎王'].openDate, '2026-12-01');
    assert.equal(f.store.get('inventory_config/open_dates').batches['鼎王-七賢店__餐廳'].openDate, '2026-12-07');
    assert.equal(f.store.get('inventory_records/2026-12-03_富野汽旅 房務_床單').count, 0);
    assert.equal(f.store.get('inventory_records/2026-12-03_鼎王-七賢店 餐廳_巾').count, 0);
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
    assert.deepEqual(result.expiredAdvanced.map(row => row.batch), ['花季A館']);
    assert.equal(f.store.get('inventory_config/open_dates').batches['花季A館'].openDate, '2026-12-06');
    assert.equal(f.store.get('inventory_records/2026-12-03_花季Ａ館 房務_床單').count, '0');
    assert.equal(result.expiredAdvanced.length, 1);
});

test('a signed receipt and counts already on the next day stay where they are', async () => {
    resetScheduleCache();
    const f = fakeDb({
        'inventory_config/master_template': { deliverySchedules: heyuSchedule, items: [heyuItem] },
        'inventory_config/open_dates': { batches: { '禾寓__餐廳': { openDate: '2026-12-03', key: '禾寓', department: '餐廳' } } },
        'inventory_batch_states/禾寓__餐廳': { openDate: '2026-12-03', openStartedAt: 4 },
        'inventory_records/2026-12-03_禾寓 餐廳_桌巾': { date: '2026-12-03', hotel: '禾寓 餐廳', item: '桌巾', count: 0 },
        'inventory_records/2026-12-07_禾寓 餐廳_桌巾': { date: '2026-12-07', hotel: '禾寓 餐廳', item: '桌巾', count: 6 },
        'logistics_records/2026-12-03_禾寓_餐廳': { date: '2026-12-03', hotelKeyword: '禾寓', deptName: '餐廳', items: [], driverSig: 'signed' },
    });
    const result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.deepEqual(result.expiredAdvanced.map(row => row.batch), ['禾寓__餐廳']);
    assert.equal(result.failures.length, 0);
    assert.equal(f.store.get('inventory_records/2026-12-03_禾寓 餐廳_桌巾').count, 0);
    assert.equal(f.store.get('inventory_records/2026-12-07_禾寓 餐廳_桌巾').count, 6);
    assert.equal(f.store.get('logistics_records/2026-12-03_禾寓_餐廳').driverSig, 'signed');
    assert.equal(f.store.get('inventory_batch_states/禾寓__餐廳').openStartedAt, null);
});

test('a daily schedule opens today, and Monday is skipped from the schedule itself', async () => {
    const rows = [{ hotel: '每日館', department: '房務', days: [0, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    const item = { hotel: '每日館 房務', baseName: '每日館', deptName: '房務', item: '巾' };
    const seed = openDate => ({
        'inventory_config/master_template': { deliverySchedules: rows, items: [item] },
        'inventory_config/open_dates': { batches: { '每日館': { openDate, key: '每日館', department: '' } } },
        'inventory_batch_states/每日館': { openDate, openStartedAt: 9, latestSignedReceiptDate: '2026-12-02' },
        'inventory_records/2026-12-04_每日館 房務_巾': { date: '2026-12-04', hotel: '每日館 房務', item: '巾', count: '4' },
    });
    resetScheduleCache();
    let f = fakeDb(seed('2026-12-04'));
    let result = await runAutoClose({ db: f.db, now: noon, logger: quiet });
    assert.equal(result.expiredAdvanced[0].openDate, '2026-12-06');
    assert.equal(f.store.get('inventory_records/2026-12-04_每日館 房務_巾').count, '4');
    assert.equal(f.store.has('inventory_records/2026-12-06_每日館 房務_巾'), false);
    assert.equal(f.store.get('inventory_batch_states/每日館').latestSignedReceiptDate, '2026-12-02');

    resetScheduleCache();
    f = fakeDb(seed('2026-12-04'));
    const monday = Date.parse('2026-12-07T08:00:00+08:00');
    result = await runAutoClose({ db: f.db, now: monday, logger: quiet });
    assert.equal(result.expiredAdvanced[0].openDate, '2026-12-08');
    assert.equal(f.store.get('inventory_records/2026-12-04_每日館 房務_巾').date, '2026-12-04');
});

test('an auto-signed receipt opens the same date as a manual signature', async () => {
    const rows = [{ hotel: '每日館', department: '房務', days: [0, 2, 3, 4, 5, 6], rule: '收件後的下一個收送日' }];
    const receipt = { date: '2026-12-04', hotelKeyword: '每日館', deptName: '房務', items: [{ itemName: '巾', actualQty: 3 }] };
    const seed = () => ({
        'inventory_config/master_template': { deliverySchedules: rows },
        'inventory_batch_states/每日館': { openDate: '2026-12-04', latestSignedReceiptDate: '2026-12-02' },
    });
    resetScheduleCache();
    let f = fakeDb(seed());
    const manual = await handleReceiptWrite({
        db: f.db, id: 'm', before: receipt, after: { ...receipt, clientSig: 'drawn' }, now: noon,
    });
    resetScheduleCache();
    f = fakeDb(seed());
    const auto = await handleReceiptWrite({
        db: f.db, id: 'a', before: receipt, after: { ...receipt, autoSigned: true }, now: noon,
    });
    assert.equal(manual.openDate, '2026-12-06');
    assert.equal(auto.openDate, manual.openDate);
    assert.equal(f.store.get('inventory_batch_states/每日館').openSetBy, 'signature');
    assert.equal(f.store.get('inventory_batch_states/每日館').latestSignedReceiptDate, '2026-12-04');
    resetScheduleCache();
    f = fakeDb({
        ...seed(),
        'inventory_config/master_template': {
            deliverySchedules: rows,
            items: [{ hotel: '每日館 房務', baseName: '每日館', deptName: '房務', item: '巾' }],
        },
        'inventory_config/open_dates': { batches: { '每日館': { openDate: '2026-12-06', key: '每日館', department: '' } } },
        'inventory_batch_states/每日館': { openDate: '2026-12-06' },
    });
    const again = await catchUpExpiredOpenDate({ db: f.db, batchId: '每日館', now: noon, logger: quiet });
    assert.equal(again.reason, 'not-expired');
    const legacy = await catchUpExpiredOpenDate({ db: f.db, batchId: '禾寓', now: noon, logger: quiet });
    assert.equal(legacy.reason, 'no-inventory-department');
});
