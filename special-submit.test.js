import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { signWashBatch, sendSheet } from './special-flow.js';
import { buildInventoryWrites, inventoryCatalog, mergeOfficeInventoryRecord } from './special-inventory.js';
import {
    BATCH_LIMIT,
    PENDING_SIGNATURE,
    SIGNATURE_JPEG_QUALITY,
    commitBatches,
    inventoryQueryGroups,
    legacySubmitPlan,
    readInventoryById,
    signatureObjectPath,
    signatureScale,
    stampSignature,
    submitPlan,
} from './special-submit.js';

test('signature export is downscaled once and stored under one object path', () => {
    assert.deepEqual(signatureScale(640, 160), { width: 360, height: 90, scale: 360 / 640 });
    assert.deepEqual(signatureScale(200, 80), { width: 200, height: 80, scale: 1 });
    assert.equal(SIGNATURE_JPEG_QUALITY, 0.55);
    assert.equal(
        signatureObjectPath('2026-12-06', 'line/1', 'wash', 10),
        'special_signatures/2026-12-06/line_1_wash_10.jpg',
    );
});

test('wash and office submits share one signature reference and keep history fields', () => {
    const docs = [
        { id: 'a', hotel: '文七', item: '特處床單', qty: 2, status: '待洗滌', receivedDate: '2026-12-01', round: 1, history: [] },
        { id: 'b', hotel: '文七', item: '特處被套', qty: 1, status: '待洗滌', receivedDate: '2026-12-01', round: 1, history: [] },
    ];
    const signature = 'https://sig.example/once';
    const washed = signWashBatch(docs, ['a', 'b'], { signature, time: '2026-12-06T01:00:00.000Z', actuals: { a: 2, b: 1 } });
    assert.equal(washed.upserts[0].washSignature, signature);
    assert.equal(washed.upserts[1].washSignature, signature);
    assert.equal(washed.upserts[0].history.at(-1).signature, washed.upserts[1].history.at(-1).signature);
    assert.equal(washed.upserts[0].history.at(-1).type, 'washed');
    const sent = sendSheet(washed.docs.map(doc => ({ ...doc, status: '已簽名', officeName: doc.item, foldedQty: doc.qty })), ['a', 'b'], {
        signature: PENDING_SIGNATURE,
        time: '2026-12-06T02:00:00.000Z',
    });
    stampSignature(sent.upserts, PENDING_SIGNATURE, signature);
    stampSignature(sent.docs, PENDING_SIGNATURE, signature);
    for (const doc of sent.upserts) {
        assert.equal(doc.officeSignature, signature);
        const sentEvent = doc.history.find(event => event.type === 'sent');
        assert.equal(sentEvent.signature, signature);
        assert.equal(sentEvent.qty, doc.qty);
        assert.equal(sentEvent.round, doc.round);
        assert.equal(JSON.stringify(doc).includes(PENDING_SIGNATURE), false);
    }
});

test('round trips drop the per-item special_items read and the blocking sheet fetch', () => {
    const wash = { before: legacySubmitPlan({ kind: 'items', items: 12 }), after: submitPlan({ kind: 'items', items: 12 }) };
    assert.equal(wash.before.specialReads, 12);
    assert.equal(wash.before.requests, 13);
    assert.equal(wash.before.uploads, 0);
    assert.equal(wash.after.specialReads, 0);
    assert.equal(wash.after.uploads, 1);
    assert.equal(wash.after.urlLookups, 1);
    assert.equal(wash.after.commits, 1);
    assert.equal(wash.after.requests, 3);

    const returned = { before: legacySubmitPlan({ kind: 'items', items: 1 }), after: submitPlan({ kind: 'items', items: 1 }) };
    assert.equal(returned.before.requests, 2);
    assert.equal(returned.after.requests, 3);
    assert.equal(returned.after.specialReads, 0);

    const open = {
        before: legacySubmitPlan({ kind: 'office-open', nameChanges: 0, templateChanged: false }),
        after: submitPlan({ kind: 'office-open' }),
    };
    assert.equal(open.before.sheetReads, 1);
    assert.equal(open.before.requests, 1);
    assert.equal(open.after.requests, 0);

    const openDirty = legacySubmitPlan({ kind: 'office-open', nameChanges: 3, templateChanged: true });
    assert.equal(openDirty.requests, 7);
    assert.equal(openDirty.serial, 7);

    const office = {
        before: legacySubmitPlan({ kind: 'office-send', items: 12, inventory: 8 }),
        after: submitPlan({ kind: 'office-send', items: 12, inventory: 8 }),
    };
    assert.equal(office.before.specialReads, 12);
    assert.equal(office.before.inventoryReads, 8);
    assert.equal(office.before.templateReads, 1);
    assert.equal(office.before.requests, 24);
    assert.equal(office.after.specialReads, 0);
    assert.equal(office.after.inventoryQueries, 1);
    assert.equal(office.after.commits, 1);
    assert.equal(office.after.requests, 4);
    assert.equal(office.after.serial, 3);
});

test('a single batch commits together, and only the 500 limit splits a commit', async () => {
    const store = new Map();
    let fail = false;
    const sizes = [];
    const deps = {
        doc: (_db, collection, id) => ({ path: `${collection}/${id}` }),
        writeBatch() {
            const staged = [];
            return {
                set(ref, data, options) {
                    staged.push([ref.path, data, options || null]);
                },
                async commit() {
                    if (fail) throw new Error('offline');
                    sizes.push(staged.length);
                    for (const [path, data, options] of staged) {
                        store.set(path, options && options.merge ? { ...store.get(path), ...data } : data);
                    }
                },
            };
        },
    };
    const one = [{ collection: 'special_items', id: 'a', data: { status: '已簽名', foldSignature: 'https://sig.example/1' } }];
    fail = true;
    await assert.rejects(() => commitBatches({}, one, deps), /offline/);
    assert.equal(store.size, 0);
    fail = false;
    assert.equal(await commitBatches({}, one, deps), 1);
    assert.equal(store.get('special_items/a').status, '已簽名');

    const many = Array.from({ length: BATCH_LIMIT + 1 }, (_unused, index) => ({
        collection: 'special_items',
        id: `id${index}`,
        data: { n: index },
    }));
    sizes.length = 0;
    assert.equal(await commitBatches({}, many, deps), 2);
    assert.deepEqual(sizes, [500, 1]);
    assert.equal(await commitBatches({}, [], deps), 0);
});

test('inventory merge reads only the ids being sent, in chunks of 10, then one batch', async () => {
    assert.equal(inventoryQueryGroups([]).length, 0);
    assert.equal(inventoryQueryGroups(['a', 'a', '', 'b']).length, 1);
    assert.equal(inventoryQueryGroups(Array.from({ length: 25 }, (_unused, index) => `id${index}`)).length, 3);

    const queries = [];
    const found = await readInventoryById(['kept', 'new-line'], {
        db: {},
        collection: (_db, name) => ({ name }),
        documentId: () => 'documentId',
        where: (field, op, ids) => ({ field, op, ids }),
        query: (col, clause) => ({ col, clause }),
        async getDocsFromServer(target) {
            queries.push(target);
            return {
                forEach(visit) {
                    if (target.clause.ids.includes('kept')) visit({ id: 'kept', data: () => ({ count: '2', specialSourceIds: ['old'] }) });
                },
            };
        },
    });
    assert.equal(queries.length, 1);
    assert.equal(queries[0].col.name, 'inventory_records');
    assert.deepEqual(queries[0].clause.ids, ['kept', 'new-line']);
    assert.equal(found.has('new-line'), false);
    const merged = mergeOfficeInventoryRecord(found.get('kept'), {
        id: 'kept',
        date: '2026-12-06',
        hotel: '文七 特處',
        item: '特處床單',
        count: '1',
        specialSourceIds: ['new'],
        signature: 'https://sig.example/once',
        note: '',
        timestamp: 't',
    });
    assert.equal(merged.count, '3');
    assert.deepEqual(merged.specialSourceIds, ['old', 'new']);
    assert.equal(merged.signature, 'https://sig.example/once');

    const catalog = inventoryCatalog([{ baseName: '文七', hotel: '文七 特處', item: '特處床單', deptName: '特處' }]);
    const records = buildInventoryWrites([
        { id: 'a', officeName: '特處床單', qty: 1, shipDate: '2026-12-08', receivedDate: '2026-12-06' },
    ], catalog.get('文七'), { signature: 'https://sig.example/once', timestamp: 't' });
    assert.equal(records.length, 1);
    assert.equal(records[0].signature, 'https://sig.example/once');
});

test('the special page no longer waits on a transaction read or the spreadsheet during submit', () => {
    const page = fs.readFileSync(new URL('./special.html', import.meta.url), 'utf8');
    assert.equal(page.includes('runTransaction'), false);
    assert.equal(page.includes('checkLatest'), false);
    assert.equal(page.includes('httpsCallable'), false);
    assert.match(page, /送出中…/);
    assert.match(page, /commitBatches/);
    assert.match(page, /requestAnimationFrame\(\(\) => \{/);
    const open = page.slice(page.indexOf("action === 'open-office'"), page.indexOf("action === 'close-office'"));
    assert.equal(open.includes('syncOfficeTemplateFromSheet'), false);
    assert.equal(open.includes('flushOfficeNames'), false);
    assert.equal(open.includes('startSaving'), false);
    const office = page.slice(page.indexOf('async function confirmOffice()'), page.indexOf("document.body.addEventListener('click'"));
    assert.equal(office.includes('loadConfig'), false);
    assert.equal(office.includes('flushOfficeNames'), false);
    assert.match(office, /Promise\.all\(\[/);
    assert.match(office, /storeSignature\(officePad\.dataUrl\(\)/);
    assert.match(office, /endSaving\(submitted\)/);
    const sign = page.slice(page.indexOf('async function confirmSign()'), page.indexOf('function slipLines('));
    assert.equal(sign.includes('render()'), false);
    assert.match(sign, /dismissItemPopup\(\)/);
    assert.match(sign, /storeSignature\(foldPad\.dataUrl\(\), doc\.id, 'fold'\)/);
    const returned = page.slice(page.indexOf('async function confirmReturn()'), page.indexOf('function toggleOfficeCheck('));
    assert.match(returned, /dismissItemPopup\(\)/);
    assert.equal(returned.includes('showItemSaved'), false);
});
