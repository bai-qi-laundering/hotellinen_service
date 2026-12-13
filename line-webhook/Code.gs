// 特處 LINE Messaging API webhook（Google Apps Script 網頁應用程式）。
// 跟 Parser.gs 放在同一個 Apps Script 專案。不使用試算表。
// LINE 傳特處＝替飯店送出當天的「特處」送洗對點單：同一次寫入建立對點單（sendwash_records，只顯示、不進盤點）
// 和特處品項（special_items，與網頁對點單同一套編號）。一飯店一天一張；第二則不寫。
// LINE 不能取消或修正，要修改請到網頁送洗對點單的「填寫紀錄」。

var PROJECT_ID = 'hotel-inventory-3a1ad';
var DEFAULT_API_KEY = 'AIzaSyBEXcnXOKRags29CvhM6TKe3N-zty-ela4';
var FALLBACK_HOTELS = [
    'H2O', '候工所', '喜達絲', '天子閣', '天慕', '好六', '好地方', '媚力泊', '宮賞', '家和',
    '富野', '富野汽旅', '巨蛋', '巨蛋一般', '帕鉑', '建工', '承億', '承億休閒', '承億健身房',
    '捷中正', '捷站前', '文一', '文七', '文旅', '日航', '日航休閒中心', '林森', '歐遊', '比歐',
    '永心', '河畔', '泊思行旅', '洲際', '然一', '癮君子', '癮室', '福客來', '禾寓', '禾鮨',
    '秝二', '秝芯', '老新', '良一', '良站前', '良西', '花季', '花季Ａ館', '花季Ｃ館', '英迪格',
    '萊特薇庭', '金馬', '鈞怡', '鉑麗', '雅樂十刻', '雅樂廚苑', '頭等艙', '駱駝', '驛館', '高廬',
    '鴨點棧明誠', '鴨點棧華夏', '麥當勞', '鼎王',
];
var PARSE_HINT = '沒看懂。請先講飯店再講數量和品項，例如：好六一條床單一條被套三條足巾';
// 網站網址；換網址時在指令碼內容設定 SITE_URL。
var DEFAULT_SITE_URL = 'https://bai-qi-laundering.github.io/hotellinen_service/';

function sendwashLink_(hotel) {
    var base = prop_('SITE_URL') || DEFAULT_SITE_URL;
    if (base.charAt(base.length - 1) !== '/') base += '/';
    return base + 'sendwash.html?hotel=' + encodeURIComponent(hotel || '') + '&department=' + encodeURIComponent('特處') + '&mode=reconcile';
}
function editText_(hotel) {
    return 'LINE 不能取消或修改。要修改請到送洗對點單的「填寫紀錄」修改' + (hotel ? '：\n' + sendwashLink_(hotel) : '。');
}
function alreadyText_(hotel) {
    return '今天的單已經送過了，這則沒有寫入。要修改請到送洗對點單的「填寫紀錄」修改：\n' + sendwashLink_(hotel);
}

function doGet() {
    return ContentService.createTextOutput('特處 LINE webhook 已部署。LINE 要呼叫的網址必須帶 ?token=。');
}

function doPost(e) {
    if (!webhookAuthorized_(e)) throw new Error('webhook token 不對');
    var body = e && e.postData && e.postData.contents;
    if (!body) return textOut_('ok');
    var payload;
    try {
        payload = JSON.parse(body);
    } catch (err) {
        return textOut_('ok');
    }
    var events = payload.events || [];
    for (var i = 0; i < events.length; i++) {
        try {
            handleEvent_(events[i]);
        } catch (err) {
            console.error(err);
            replyText_(events[i] && events[i].replyToken, '沒有寫進特處，請稍後再試。');
        }
    }
    return textOut_('ok');
}

function webhookAuthorized_(e) {
    var expected = prop_('LINE_WEBHOOK_TOKEN');
    var given = e && e.parameter ? String(e.parameter.token || '') : '';
    if (!expected || given !== expected) return false;
    var signature = header_(e, 'x-line-signature');
    if (!signature) return true;
    return lineSignatureOk_(e.postData.contents || '', signature);
}

function header_(e, name) {
    var bags = [e && e.headers, e && e.requestHeaders];
    for (var i = 0; i < bags.length; i++) {
        var headers = bags[i];
        if (!headers) continue;
        var keys = Object.keys(headers);
        for (var j = 0; j < keys.length; j++) {
            if (String(keys[j]).toLowerCase() === name) return String(headers[keys[j]] || '');
        }
    }
    return '';
}

function lineSignatureOk_(body, signature) {
    var secret = prop_('LINE_CHANNEL_SECRET');
    if (!secret) return false;
    var digest = Utilities.base64Encode(Utilities.computeHmacSha256Signature(body, secret));
    return digest === signature;
}

function handleEvent_(event) {
    if (!event || seenEvent_(event.webhookEventId)) return;
    if (event.type === 'postback') {
        handlePostback_(event);
        markEvent_(event.webhookEventId);
        return;
    }
    if (event.type !== 'message' || !event.message || event.message.type !== 'text') return;
    handleText_(event);
    markEvent_(event.webhookEventId);
}

function handleText_(event) {
    var text = String(event.message.text || '');
    var userId = event.source && event.source.userId || '';
    var grouped = isGroup_(event);
    if (isCancelCommand(text)) {
        replyText_(event.replyToken, editText_(''));
        return;
    }
    var catalog = loadCatalog_();
    var parsed = parseSpecialEntry(text, {
        hotels: catalog.hotels,
        items: catalog.items,
        receivedDate: taipeiToday(event.timestamp ? new Date(event.timestamp) : new Date()),
    });
    if (!parsed.ok) {
        if (grouped && !mentionsHotelOrItem(text, catalog)) return;
        replyText_(event.replyToken, PARSE_HINT);
        return;
    }
    var messageId = String(event.message.id || '');
    var time = event.timestamp ? new Date(event.timestamp).toISOString() : new Date().toISOString();
    var meta = { time: time, userId: userId, displayName: displayName_(event.source), messageId: messageId };
    var record = buildLineSendwashRecord(parsed, meta);
    // 一飯店一天一張：今天已有對點單（LINE 或網頁送的）就不寫。
    if (getDoc_('sendwash_records/' + encodeURIComponent(record.id))) {
        replyText_(event.replyToken, alreadyText_(parsed.hotel));
        return;
    }
    var docs = buildLineDocs(parsed, meta);
    if (!commitNew_([{ collection: 'sendwash_records', doc: record }].concat(docs.map(function (doc) {
        return { collection: 'special_items', doc: doc };
    })))) {
        replyText_(event.replyToken, alreadyText_(parsed.hotel));
        return;
    }
    var summary = lineSummary(parsed.hotel, parsed.lines);
    // 卡片被 LINE 拒收時（回覆權杖還沒用掉），改回純文字，確保有人知道已經寫入。
    if (!reply_(event.replyToken, [flexSaved_(summary, parsed.hotel)])) {
        replyText_(event.replyToken, '已送出特處，送洗對點單已填好：' + summary + '\n今天這間只能送這一張。要修改請到送洗對點單的「填寫紀錄」：\n' + sendwashLink_(parsed.hotel));
    }
}

// 舊卡片上的「刪除這筆」：LINE 不能取消或修改，改請到網頁修改。
function handlePostback_(event) {
    var data = event.postback && event.postback.data || '';
    if (!/^delete:/.test(data)) return;
    replyText_(event.replyToken, editText_(''));
}

function flexSaved_(summary, hotel) {
    var shown = summary.length > 280 ? summary.slice(0, 280) + '…' : summary;
    return {
        type: 'flex',
        altText: shown,
        contents: {
            type: 'bubble',
            body: {
                type: 'box',
                layout: 'vertical',
                contents: [
                    { type: 'text', text: '已送出特處，送洗對點單已填好', weight: 'bold', size: 'md', color: '#134e4a', wrap: true },
                    { type: 'text', text: shown, wrap: true, weight: 'bold', size: 'xl', margin: 'md' },
                    { type: 'text', text: '今天這間只能送這一張。打錯不能從 LINE 改，請按下面到對點單的填寫紀錄修改；已經開始洗滌的品項要請辦公室或老闆後台處理。', wrap: true, size: 'sm', color: '#78716c', margin: 'md' },
                ],
            },
            footer: {
                type: 'box',
                layout: 'vertical',
                contents: [
                    {
                        type: 'button',
                        style: 'primary',
                        color: '#1d4ed8',
                        height: 'sm',
                        action: { type: 'uri', label: '到對點單修改', uri: sendwashLink_(hotel) },
                    },
                ],
            },
        },
    };
}

function isGroup_(event) {
    var type = event.source && event.source.type;
    return type === 'group' || type === 'room';
}

function displayName_(source) {
    if (!source || !source.userId) return '';
    var token = prop_('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token) return '';
    var url = 'https://api.line.me/v2/bot/profile/' + encodeURIComponent(source.userId);
    if (source.type === 'group' && source.groupId) {
        url = 'https://api.line.me/v2/bot/group/' + encodeURIComponent(source.groupId) + '/member/' + encodeURIComponent(source.userId);
    } else if (source.type === 'room' && source.roomId) {
        url = 'https://api.line.me/v2/bot/room/' + encodeURIComponent(source.roomId) + '/member/' + encodeURIComponent(source.userId);
    }
    var res = UrlFetchApp.fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) return '';
    try {
        return String(JSON.parse(res.getContentText()).displayName || '');
    } catch (err) {
        return '';
    }
}

function loadCatalog_() {
    var cache = CacheService.getScriptCache();
    var hit = cache.get('special-catalog-v1');
    if (hit) {
        try { return JSON.parse(hit); } catch (err) { /* 快取壞了就重讀 */ }
    }
    var data = getDoc_('inventory_config/master_template');
    var catalog = data ? catalogFromTemplate_(data) : { hotels: FALLBACK_HOTELS.slice(), items: [] };
    if (!catalog.hotels.length) catalog.hotels = FALLBACK_HOTELS.slice();
    try { cache.put('special-catalog-v1', JSON.stringify(catalog), 600); } catch (err) { /* 清單太大就不要快取 */ }
    return catalog;
}

function catalogFromTemplate_(data) {
    var hotels = [];
    var items = [];
    function add(list, value) {
        var name = String(value || '').replace(/^\s+|\s+$/g, '');
        if (name && list.indexOf(name) === -1) list.push(name);
    }
    var rows = data.items || [];
    for (var i = 0; i < rows.length; i++) {
        add(hotels, rows[i].baseName);
        add(items, rows[i].item);
    }
    var schedules = data.deliverySchedules || [];
    for (var j = 0; j < schedules.length; j++) add(hotels, schedules[j].hotel);
    return { hotels: hotels, items: items };
}

function replyText_(replyToken, text) {
    if (!text) return;
    reply_(replyToken, [{ type: 'text', text: text }]);
}

// 回覆成功傳回 true。LINE 拒收時記到「執行作業」紀錄，不再默默失敗。
function reply_(replyToken, messages) {
    var token = prop_('LINE_CHANNEL_ACCESS_TOKEN');
    if (!token) { console.error('沒有設定 LINE_CHANNEL_ACCESS_TOKEN，無法回覆'); return false; }
    if (!replyToken || !messages || !messages.length) return false;
    var res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + token },
        payload: JSON.stringify({ replyToken: replyToken, messages: messages }),
        muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code >= 200 && code < 300) return true;
    console.error('LINE 回覆失敗 ' + code + '：' + res.getContentText());
    return false;
}

function seenEvent_(id) {
    if (!id) return false;
    return CacheService.getScriptCache().get('evt:' + id) === '1';
}

function markEvent_(id) {
    if (!id) return;
    try { CacheService.getScriptCache().put('evt:' + id, '1', 600); } catch (err) { /* 略過 */ }
}

function prop_(name) {
    return String(PropertiesService.getScriptProperties().getProperty(name) || '').replace(/^\s+|\s+$/g, '');
}

function textOut_(body) {
    return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.TEXT);
}

function apiKey_() {
    return prop_('FIREBASE_API_KEY') || DEFAULT_API_KEY;
}

function firestoreRoot_() {
    return 'https://firestore.googleapis.com/v1/projects/' + PROJECT_ID + '/databases/(default)/documents';
}

// 一次寫入多份新文件；任一份已存在就整批不寫，回傳 false。
function commitNew_(entries) {
    var base = 'projects/' + PROJECT_ID + '/databases/(default)/documents/';
    var writes = entries.map(function (entry) {
        var fields = {};
        var keys = Object.keys(entry.doc);
        for (var i = 0; i < keys.length; i++) {
            if (keys[i] !== 'id') fields[keys[i]] = entry.doc[keys[i]];
        }
        return {
            update: { name: base + entry.collection + '/' + entry.doc.id, fields: fsFields_(fields) },
            currentDocument: { exists: false },
        };
    });
    var res = UrlFetchApp.fetch(firestoreRoot_() + ':commit?key=' + encodeURIComponent(apiKey_()), {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ writes: writes }),
        muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code >= 200 && code < 300) return true;
    var text = res.getContentText() || '';
    if (code === 409 || /ALREADY_EXISTS|FAILED_PRECONDITION/.test(text)) return false;
    throw new Error('Firestore 寫入失敗 ' + code);
}

function getDoc_(path) {
    var url = firestoreRoot_() + '/' + path + '?key=' + encodeURIComponent(apiKey_());
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return null;
    var body = JSON.parse(res.getContentText());
    return fsUnwrap_({ mapValue: { fields: body.fields || {} } });
}

function fsFields_(obj) {
    var fields = {};
    var keys = Object.keys(obj || {});
    for (var i = 0; i < keys.length; i++) fields[keys[i]] = fsWrap_(obj[keys[i]]);
    return fields;
}

function fsWrap_(value) {
    if (value === null || value === undefined) return { nullValue: null };
    if (typeof value === 'boolean') return { booleanValue: value };
    if (typeof value === 'number') {
        if (Math.floor(value) === value && Math.abs(value) <= 9007199254740991) return { integerValue: String(value) };
        return { doubleValue: value };
    }
    if (typeof value === 'string') return { stringValue: value };
    if (Object.prototype.toString.call(value) === '[object Array]') {
        return { arrayValue: { values: value.map(fsWrap_) } };
    }
    var fields = {};
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) fields[keys[i]] = fsWrap_(value[keys[i]]);
    return { mapValue: { fields: fields } };
}

function fsUnwrap_(value) {
    if (!value || typeof value !== 'object') return null;
    if (Object.prototype.hasOwnProperty.call(value, 'stringValue')) return value.stringValue;
    if (Object.prototype.hasOwnProperty.call(value, 'booleanValue')) return value.booleanValue;
    if (Object.prototype.hasOwnProperty.call(value, 'integerValue')) return Number(value.integerValue);
    if (Object.prototype.hasOwnProperty.call(value, 'doubleValue')) return value.doubleValue;
    if (Object.prototype.hasOwnProperty.call(value, 'nullValue')) return null;
    if (Object.prototype.hasOwnProperty.call(value, 'timestampValue')) return value.timestampValue;
    if (value.arrayValue) return (value.arrayValue.values || []).map(fsUnwrap_);
    if (value.mapValue) {
        var out = {};
        var fields = value.mapValue.fields || {};
        var keys = Object.keys(fields);
        for (var i = 0; i < keys.length; i++) out[keys[i]] = fsUnwrap_(fields[keys[i]]);
        return out;
    }
    return null;
}
