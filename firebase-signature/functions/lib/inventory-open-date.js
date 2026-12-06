/* 盤點開放日期：一間實體飯店一批，收送日設定單獨列出的非房務部門自成一批。
 * 簽收（或兩天未簽自動結單）後由雲端函式寫入下一批 openDate，現場只能寫入 openDate。
 * 瀏覽器與 Cloud Functions 共用；需先載入 flower-branch.js。 */
(function (root) {
    const TODAY_HOTELS = ['歐遊', 'H2O', '花季Ａ館', '花季Ｃ館', '花季', '文七', '好六', '媚力泊'];
    const YESTERDAY_HOTELS = ['捷中正'];
    const SUMMARY_PATH = ['inventory_config', 'open_dates'];
    const STATE_COLLECTION = 'inventory_batch_states';

    const norm = value => String(value ?? '').normalize('NFKC').replace(/\s/g, '');
    // 「A館 房務」取最後一段；房務部／餐飲部視同房務／餐飲。
    function dept(value) {
        const parts = String(value ?? '').normalize('NFKC').trim().split(/\s+/);
        const last = norm(parts[parts.length - 1]);
        return last === '房務部' || last === '餐飲部' ? last.slice(0, -1) : last;
    }
    function key(hotel) {
        const branch = root.FlowerBranch && root.FlowerBranch.batchKey(hotel);
        if (branch) return branch;
        const name = norm(hotel);
        if (name === '承億休閒' || name === '承億健身房') return '承億';
        if (name === '日航休閒' || name === '日航休閒中心') return '日航';
        // 巨蛋一般不一定每天有，日期跟著巨蛋。
        if (name === '巨蛋一般') return '巨蛋';
        // 富野汽旅的物流單寫在富野底下（汽旅 房務）；富野制服也跟著富野。
        if (name === '富野汽旅' || name === '富野制服') return '富野';
        return name;
    }
    // H2O、花季（含 A/C 館）的制服不受簽收批次鎖。
    // 沒有固定收送的飯店：開單日期不受限，現場自己選。
    const FREE_DATE_HOTELS = ['雅樂十刻'];
    // 自成一批的部門，但飯店本身被簽收時也一起開下一批（日期照部門自己的收送日）。
    const LINKED_DEPARTMENTS = { 好六: ['特處'], 花季: ['特處'], H2O: ['特處'], 驛館: ['特處'], 捷中正: ['特處'] };
    function usesReceiptLock(base, department) {
        const b = norm(key(base) || base);
        if (FREE_DATE_HOTELS.includes(b)) return false;
        return !(/^制服部?$/.test(dept(department)) && (b === 'H2O' || /^花季(?:[AC]館)?$/.test(b)));
    }
    // 物流單的 hotelKeyword／deptName 換回盤點用的實體飯店與部門。
    function receiptBase(hotelKeyword, deptName) {
        const branch = root.FlowerBranch;
        const written = branch ? branch.canonicalWrite(hotelKeyword, deptName) : { hotelKeyword, deptName, building: '' };
        return {
            base: written.building ? `${written.hotelKeyword}${written.building}館` : String(written.hotelKeyword || '').trim(),
            department: dept(written.deptName),
        };
    }
    function scheduleRow(schedules, batchKey, department) {
        return (Array.isArray(schedules) ? schedules : []).find(row =>
            key(row.hotel) === batchKey && dept(row.department) === dept(department)) || null;
    }
    function batchFor(base, department, schedules) {
        if (!norm(base) || !usesReceiptLock(base, department)) return null;
        const batchKey = key(base), d = dept(department);
        const own = !!d && d !== '房務' && !!scheduleRow(schedules, batchKey, d);
        return {
            id: own ? `${batchKey}__${d}` : batchKey,
            key: batchKey,
            department: own ? d : '',
            scheduleDepartment: own ? d : '房務',
        };
    }

    function linkedBatches(batch, schedules) {
        if (!batch || batch.department) return [];
        return (LINKED_DEPARTMENTS[batch.key] || []).map(d => batchFor(batch.key, d, schedules))
            .filter(b => b && b.department && b.id !== batch.id);
    }
    function linkedTo(batch) {
        return batch && batch.department && (LINKED_DEPARTMENTS[batch.key] || []).includes(batch.department) ? batch.key : '';
    }

    const day = value => {
        const m = String(value || '').match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
    };
    function addDays(value, amount) {
        const [y, m, d] = value.split('-').map(Number), date = new Date(Date.UTC(y, m - 1, d + amount));
        return date.toISOString().slice(0, 10);
    }
    const weekday = value => new Date(value + 'T00:00:00Z').getUTCDay();
    function parseDays(value) {
        if (Array.isArray(value)) return value.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6);
        const map = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
        return String(value || '').normalize('NFKC').replace(/星期|禮拜|週|周/g, '').split(/[、,，;；/|\s]+/)
            .filter(Boolean).map(part => part in map ? map[part] : /^[0-7]$/.test(part) ? Number(part) % 7 : -1)
            .filter(n => n >= 0);
    }
    function deliveryStep(rule) {
        const value = norm(rule);
        if (value === '收件後的下一個收送日') return 1;
        return /^收件後(?:的)?(?:第|下)(?:2|二|兩)個(?:收送日|工作日)$/.test(value) ? 2 : 0;
    }
    // 與盤點頁 getTargetDateStr(…, ignoreBatchState=true) 相同：refDate 當天盤點應寫入哪一天的單據。
    function targetDate(batch, refDate, schedules) {
        const ref = day(refDate);
        if (!ref) throw new Error('日期格式錯誤');
        if (batch.key === '喜達絲') return addDays(ref, 1);
        const row = scheduleRow(schedules, batch.key, batch.scheduleDepartment);
        const days = row ? parseDays(row.days) : [], step = row ? deliveryStep(row.rule) : 0;
        if (days.length && step) {
            let matched = 0;
            for (let offset = 1; offset <= 7 * step; offset++) {
                const candidate = addDays(ref, offset);
                if (days.includes(weekday(candidate)) && ++matched === step) return candidate;
            }
        }
        if (TODAY_HOTELS.some(word => batch.key.includes(norm(word)))) return ref;
        if (YESTERDAY_HOTELS.some(word => batch.key.includes(norm(word)))) return addDays(ref, -1);
        return addDays(ref, 1);
    }
    // 已簽收 signedDate 之後的下一張單據日期（一定晚於 signedDate）。
    function nextOpenDate(signedDate, batch, schedules) {
        const last = day(signedDate);
        if (!last) throw new Error('找不到已簽收單據日期');
        for (let offset = 0; offset <= 60; offset++) {
            const next = targetDate(batch, addDays(last, offset), schedules);
            if (next > last) return next;
        }
        throw new Error('找不到下一批單據日期，請檢查收送日設定');
    }

    const filled = value => value !== undefined && value !== null && String(value).trim() !== '';
    const signed = receipt => !!receipt && !receipt.manualDeletedReceipt && !!(receipt.clientSig || receipt.driverSig);
    // 簽名從無到有＝結單；從有到無（撤銷、刪單）＝退回。其他寫入不動批次。
    function signatureChange(before, after) {
        const was = signed(before), now = signed(after);
        if (!was && now) return { type: 'signed', receipt: after };
        if (was && !now) return { type: 'removed', receipt: before };
        return null;
    }
    function advancePatch(state, receipt, nextOpen, now, reason) {
        const date = day(receipt.date), current = state || {};
        if (!date || !receipt.id) throw new Error('簽收單據缺少日期或識別碼');
        const open = day(current.openDate), latest = day(current.latestSignedReceiptDate);
        // 以開放日期判斷是否已處理：開放的單比這張晚，表示這批已結過（同一車另一部門、另一方簽名或補簽舊單）。
        const keep = !!open && open > date;
        if (keep && latest >= date) return null;
        // 沒有開放日期的舊狀態：只處理不早於已知簽收日的單。
        if (!open && latest > date) return null;
        const openDate = keep ? open : nextOpen;
        // 舊版簽收頁可能已先寫入同一天的 latestSignedReceiptDate；那時前一張沿用原紀錄。
        const replaces = latest && latest < date;
        return {
            latestSignedReceiptDate: date,
            latestSignedReceiptId: receipt.id,
            previousSignedReceiptDate: replaces ? latest : day(current.previousSignedReceiptDate),
            previousSignedReceiptId: replaces ? current.latestSignedReceiptId || '' : current.previousSignedReceiptId || '',
            openDate,
            openStartedAt: keep ? current.openStartedAt || null : null,
            openSetBy: keep ? current.openSetBy || reason : reason,
            latestCloseReason: reason,
            // 舊版盤點頁讀 lockedDate；上線過渡期保持一致。
            lockedDate: openDate,
            lockedDepartment: '',
            departmentLockedDates: null,
            needsReview: '',
            updatedAt: now,
        };
    }
    function revertPatch(state, receipt, now) {
        const date = day(receipt.date), current = state || {};
        if (!date || day(current.latestSignedReceiptDate) !== date) return null;
        if (current.latestSignedReceiptId && receipt.id && current.latestSignedReceiptId !== receipt.id) return null;
        if (current.openStartedAt && day(current.openDate) !== date)
            return { review: `${date} 簽名已撤銷，但下一批 ${day(current.openDate)} 已有盤點數量，日期沒有自動退回，請在老闆頁核對` };
        if (!day(current.previousSignedReceiptDate))
            return { review: `${date} 簽名已撤銷，找不到前一張簽收單，日期沒有自動退回，請在老闆頁核對` };
        return {
            latestSignedReceiptDate: day(current.previousSignedReceiptDate),
            latestSignedReceiptId: current.previousSignedReceiptId || '',
            previousSignedReceiptDate: '',
            previousSignedReceiptId: '',
            openDate: date,
            openStartedAt: null,
            openSetBy: 'revert',
            latestCloseReason: 'revert',
            lockedDate: date,
            lockedDepartment: '',
            departmentLockedDates: null,
            needsReview: '',
            updatedAt: now,
        };
    }
    // 物流頁：未簽名的單在單據日期後兩天中午自動結單。
    const closeAt = openDate => Date.parse(day(openDate) + 'T12:00:00+08:00') + 2 * 86400000;
    const autoCloseDue = (openDate, now) => !!day(openDate) && now >= closeAt(openDate);
    const closable = (receipt, openDate) => !!receipt && !receipt.manualDeletedReceipt &&
        day(receipt.date) === day(openDate) && Array.isArray(receipt.items) && receipt.items.length > 0;
    function summaryEntry(state, batch) {
        return {
            openDate: day(state.openDate),
            key: batch.key,
            department: batch.department,
            latestSignedReceiptDate: day(state.latestSignedReceiptDate),
            openSetBy: state.openSetBy || '',
            needsReview: state.needsReview || '',
            updatedAt: state.updatedAt || 0,
        };
    }
    // 盤點存檔：只能寫入開放日期。
    function checkWrite(entry, date) {
        if (!entry || !day(entry.openDate)) throw new Error('此飯店尚未設定開放單據日期，請老闆在後台設定，現場暫停填寫');
        if (day(date) !== day(entry.openDate))
            throw new Error(`此飯店目前只能填寫 ${day(entry.openDate)} 的單據，請返回重新開啟飯店`);
    }

    function taipeiToday(now = Date.now()) {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(new Date(now));
    }
    // 開放日比今天早超過 1 天（今天 12/6、開放 12/4 算過期；12/5 不算）。
    function openDateExpired(openDate, today) {
        const open = day(openDate), current = day(today);
        return !!open && !!current && open < addDays(current, -1);
    }
    // 開放日比今天早超過 2 天（今天 12/6、開放 12/3 算過期未結；12/4 仍交給兩天未簽的原規則）。
    function openDateStale(openDate, today) {
        const open = day(openDate), current = day(today);
        return !!open && !!current && open < addDays(current, -2);
    }
    // 今天之後的下一張單據日期，沿用收送日與收送規則（nextOpenDate）。
    function nextOpenAfterToday(today, batch, schedules) {
        const current = day(today);
        const next = nextOpenDate(current, batch, schedules);
        if (!(next > current)) throw new Error('下一個收送日沒有晚於今天');
        return next;
    }
    // 現場複點有數字時以複點為準，否則看初點。空白當 0；不是數字則無法判斷。
    function inventoryQuantity(record) {
        if (!record || record.item === '_MANUAL_BORDER_') return 0;
        const raw = record.doubleCount !== undefined && record.doubleCount !== null && String(record.doubleCount).trim() !== ''
            ? record.doubleCount : record.count;
        if (raw === undefined || raw === null || String(raw).trim() === '') return 0;
        const n = Number(String(raw).trim());
        return Number.isFinite(n) ? n : NaN;
    }
    function inventoryHasQuantity(record) {
        if (!record || record.item === '_MANUAL_BORDER_') return false;
        const n = inventoryQuantity(record);
        return !Number.isFinite(n) || n !== 0;
    }
    // 品項任一數量欄不是 0，才算物流單真的有貨。純 0 不算。無法解讀的值視為有貨，避免誤推進。
    function lineQuantity(item) {
        if (item == null || typeof item !== 'object') {
            const n = Number(item);
            return Number.isFinite(n) ? n : NaN;
        }
        const values = [item.actualQty, item.originalQty, item.bqQty];
        let unreadable = false;
        for (const raw of values) {
            if (raw === undefined || raw === null || String(raw).trim() === '') continue;
            const n = Number(raw);
            if (!Number.isFinite(n)) unreadable = true;
            else if (n !== 0) return n;
        }
        return unreadable ? NaN : 0;
    }
    function receiptHasPositiveItem(receipt) {
        const items = receipt?.items;
        if (!Array.isArray(items) || !items.length) return false;
        return items.some(item => {
            const n = lineQuantity(item);
            return !Number.isFinite(n) || n !== 0;
        });
    }
    // 老闆改日期、空單自動推進都走這份：開放日換了，第一筆盤點時間必須清掉，撤銷簽名才不會誤判下一批已開始。
    function replaceOpenDatePatch(newDate, now, reason) {
        const date = day(newDate);
        if (!date) throw new Error('日期格式錯誤');
        return {
            openDate: date,
            lockedDate: date,
            lockedDepartment: '',
            departmentLockedDates: null,
            openStartedAt: null,
            openSetBy: reason || '',
            needsReview: '',
            updatedAt: now,
        };
    }
    function entryForBatch(batches, id) {
        if (!batches) return null;
        if (Object.prototype.hasOwnProperty.call(batches, id)) return batches[id];
        const target = norm(id);
        for (const [storedId, entry] of Object.entries(batches)) {
            if (norm(storedId) === target) return entry;
        }
        return null;
    }
    function summaryBatch(id, entry) {
        const raw = String(id);
        const splitAt = raw.indexOf('__');
        const keyFromId = splitAt >= 0 ? raw.slice(0, splitAt) : raw;
        const deptFromId = splitAt >= 0 ? raw.slice(splitAt + 2) : '';
        const department = entry && entry.department ? entry.department : deptFromId;
        return {
            id: raw,
            key: entry && entry.key ? entry.key : keyFromId,
            department,
            scheduleDepartment: department || '房務',
        };
    }
    // 有盤點部門：master_template 品項經 batchFor 對上的批次（全名相等，半形全形視為同一館）。
    // 對不上的舊鍵（例如只有「禾寓 餐廳」時的「禾寓」）不可改，並提示改到同全名的部門批次。
    // 不以字首併客戶：鼎王與鼎王-七賢店、富野與富野汽旅是不同識別；富野汽旅要進富野只走既有的 batchFor。
    function describeOpenDateBatches(items, schedules, batches) {
        const real = new Map();
        for (const row of items || []) {
            const batch = batchFor(row.baseName, row.deptName, schedules);
            if (!batch) continue;
            const id = norm(batch.id);
            if (!real.has(id)) real.set(id, { batch, hotels: new Set() });
            if (row.hotel) real.get(id).hotels.add(row.hotel);
        }
        const rows = [];
        for (const group of real.values()) {
            rows.push({
                batch: group.batch,
                hotels: [...group.hotels].sort((a, b) => String(a).localeCompare(String(b), 'zh-Hant')),
                entry: entryForBatch(batches, group.batch.id),
                editable: true,
                hint: '',
            });
        }
        const covered = new Set(real.keys());
        for (const [id, entry] of Object.entries(batches || {})) {
            if (covered.has(norm(id))) continue;
            const batch = summaryBatch(id, entry);
            const suggestions = [...real.values()]
                .filter(group => group.batch.department && norm(group.batch.key) === norm(batch.key))
                .sort((a, b) => String(a.batch.department).localeCompare(String(b.batch.department), 'zh-Hant'));
            const hint = suggestions.length
                ? '請改 ' + suggestions.map(group => `${group.batch.key}｜${group.batch.department}`).join('、')
                : '';
            rows.push({ batch, hotels: [], entry: entry || null, editable: false, hint });
        }
        rows.sort((a, b) => Number(!!b.entry?.needsReview) - Number(!!a.entry?.needsReview)
            || Number(b.editable) - Number(a.editable)
            || Number(!!b.hotels.length) - Number(!!a.hotels.length)
            || String(a.batch.id).localeCompare(String(b.batch.id), 'zh-Hant'));
        return rows;
    }

    const api = {
        TODAY_HOTELS, YESTERDAY_HOTELS, SUMMARY_PATH, STATE_COLLECTION, FREE_DATE_HOTELS, LINKED_DEPARTMENTS, linkedBatches, linkedTo,
        dept, key, norm, usesReceiptLock, receiptBase, scheduleRow, batchFor, day, addDays, parseDays, deliveryStep,
        targetDate, nextOpenDate, nextOpenAfterToday, filled, signed, signatureChange, advancePatch, revertPatch,
        closeAt, autoCloseDue, closable, summaryEntry, checkWrite, taipeiToday, openDateExpired, openDateStale,
        inventoryQuantity, inventoryHasQuantity, lineQuantity, receiptHasPositiveItem, replaceOpenDatePatch, describeOpenDateBatches,
    };
    root.InventoryOpenDate = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof globalThis === 'object' ? globalThis : this);
