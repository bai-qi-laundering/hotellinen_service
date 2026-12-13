// LINE 傳特處＝送出當天特處送洗對點單；第二則不寫；LINE 不能取消或修改。用假的 Apps Script／LINE／Firestore 跑 Code.gs。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function harness({ existing = {}, rejectFlex = false } = {}) {
    const store = new Map(Object.entries(existing));
    const replies = [], commits = [];
    const response = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
    const unwrapName = name => name.split('/documents/')[1] || '';
    const sandbox = {
        console,
        PropertiesService: { getScriptProperties: () => ({ getProperty: name => ({ LINE_CHANNEL_ACCESS_TOKEN: 'tok' })[name] || '' }) },
        CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
        Utilities: {},
        ContentService: { createTextOutput: text => ({ setMimeType: () => text }), MimeType: { TEXT: 'text' } },
        UrlFetchApp: {
            fetch(url, options = {}) {
                if (url.startsWith('https://api.line.me/v2/bot/message/reply')) {
                    const messages = JSON.parse(options.payload).messages;
                    if (rejectFlex && messages[0].type === 'flex') return response(400, { message: 'invalid flex' });
                    replies.push(messages); return response(200, {});
                }
                if (url.startsWith('https://api.line.me/')) return response(200, { displayName: '王小姐' });
                if (url.includes(':commit')) {
                    const writes = JSON.parse(options.payload).writes;
                    commits.push(writes);
                    if (writes.some(w => store.has(unwrapName(w.update.name)))) return response(409, { error: { status: 'ALREADY_EXISTS' } });
                    writes.forEach(w => store.set(unwrapName(w.update.name), w.update.fields));
                    return response(200, {});
                }
                const path = decodeURIComponent(url.split('/documents/')[1].split('?')[0]);
                if (path === 'inventory_config/master_template') return response(200, { fields: { items: { arrayValue: { values: [
                    { mapValue: { fields: { baseName: { stringValue: '好六' }, item: { stringValue: '特處床單' } } } }] } } } });
                return store.has(path) ? response(200, { fields: store.get(path) }) : response(404, {});
            },
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(new URL('./Parser.gs', import.meta.url), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(new URL('./Code.gs', import.meta.url), 'utf8'), sandbox);
    return { sandbox, store, replies, commits };
}
const textEvent = (text, id = 'm1') => ({ type: 'message', replyToken: 'r', timestamp: Date.parse('2026-12-13T02:00:00Z'),
    source: { type: 'user', userId: 'U1' }, message: { type: 'text', id, text } });
const sendwashId = encodeURIComponent(JSON.stringify(['好六', '特處', '2026-12-13']));

test('第一則：同一次寫入建立特處對點單和特處品項，對點單不進盤點', () => {
    const h = harness();
    h.sandbox.handleText_(textEvent('好六一條床單兩條被套'));
    assert.equal(h.commits.length, 1);
    const names = h.commits[0].map(w => w.update.name.split('/documents/')[1]);
    assert.deepEqual(names, [`sendwash_records/${sendwashId}`, 'special_items/sp_receipt_2026-12-13_好六_特處床單', 'special_items/sp_receipt_2026-12-13_好六_特處被套']);
    assert.ok(h.commits[0].every(w => w.currentDocument.exists === false));
    const record = h.commits[0][0].update.fields;
    assert.equal(record.inventoryHotel.stringValue, '');
    assert.equal(record.department.stringValue, '特處');
    assert.equal(record.items.arrayValue.values[1].mapValue.fields.quantity.stringValue, '2');
    const card = JSON.stringify(h.replies[0]);
    assert.ok(card.includes('送洗對點單已填好') && card.includes('sendwash.html?hotel=%E5%A5%BD%E5%85%AD') && !card.includes('postback'));
});

test('同一間飯店同一天第二則：特處和對點單都不寫，回覆已送過', () => {
    const h = harness();
    h.sandbox.handleText_(textEvent('好六一條床單'));
    h.sandbox.handleText_(textEvent('好六三條被套', 'm2'));
    assert.equal(h.commits.length, 1);
    assert.ok(h.replies[1][0].text.startsWith('今天的單已經送過了'));
    assert.equal([...h.store.keys()].filter(k => k.startsWith('special_items/')).length, 1);
});

test('網頁已先送出今天的特處對點單時，LINE 也不寫', () => {
    const h = harness({ existing: { [`sendwash_records/${sendwashId}`]: { hotel: { stringValue: '好六' } } } });
    h.sandbox.handleText_(textEvent('好六一條床單'));
    assert.equal(h.commits.length, 0);
    assert.ok(h.replies[0][0].text.startsWith('今天的單已經送過了'));
});

test('兩則幾乎同時到：第二則的整批寫入失敗，不會留下半批', () => {
    const h = harness();
    h.store.set('special_items/sp_receipt_2026-12-13_好六_特處床單', {});
    h.sandbox.handleText_(textEvent('好六一條床單'));
    assert.equal([...h.store.keys()].some(k => k.startsWith('sendwash_records/')), false);
    assert.ok(h.replies[0][0].text.startsWith('今天的單已經送過了'));
});

test('LINE 不能取消；舊卡片的刪除按鈕也改請到網頁修改', () => {
    const h = harness();
    h.sandbox.handleText_(textEvent('取消上一筆'));
    h.sandbox.handlePostback_({ type: 'postback', replyToken: 'r', postback: { data: 'delete:en_abc_123' } });
    assert.equal(h.commits.length, 0);
    assert.ok(h.replies.every(r => r[0].text.startsWith('LINE 不能取消或修改')));
});

test('LINE 拒收卡片時改回純文字，仍告訴對方已寫入', () => {
    const h = harness({ rejectFlex: true });
    const errors = [];
    h.sandbox.console = { error: msg => errors.push(String(msg)) };
    h.sandbox.handleText_(textEvent('好六一條床單'));
    assert.equal(h.commits.length, 1);
    assert.equal(h.replies.length, 1);
    assert.ok(h.replies[0][0].text.startsWith('已送出特處，送洗對點單已填好') && h.replies[0][0].text.includes('sendwash.html'));
    assert.ok(errors.some(e => e.includes('LINE 回覆失敗 400')));
});
