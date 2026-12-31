/* 同一客戶同一部門的名稱正規化。瀏覽器以 script 載入，Cloud Functions 以 side-effect import。
 * 花季不把 C館改成 B館。承億健身房／休閒、日航休閒中心、巨蛋一般折回母飯店，不另立客戶。
 * 舊單不在這裡改寫，只在讀取與新寫入時折成同一名稱。 */
(function (root) {
    const clean = value => String(value || '').normalize('NFKC').replace(/\s+/g, '');
    // display 是出帳與新寫入用的部門。bases 是範本把部門黏在飯店名上的寫法。
    // parentDept 只在「母飯店 + 這個部門」本身就是這張單時才對上；日航特處是另一個部門，不能靠這個併進來。
    const departmentAliases = [
        { parent: '承億', bases: ['承億健身房'], dept: '健身房', display: '健身房', parentDept: true },
        { parent: '承億', bases: ['承億休閒'], dept: '休閒', display: '休閒', parentDept: true },
        { parent: '日航', bases: ['日航休閒中心', '日航休閒'], dept: '休閒中心', display: '休閒中心', parentDept: true },
        { parent: '日航', bases: ['日航休閒中心', '日航休閒'], dept: '特處', display: '休閒中心 特處', parentDept: false },
        // 巨蛋一般是巨蛋的一個單位：簽收單、後台、對帳都算巨蛋「一般處理」。
        { parent: '巨蛋', bases: ['巨蛋一般'], dept: '一般處理', display: '一般處理', parentDept: true },
    ];
    const FOLDED_PARENTS = ['承億', '日航', '巨蛋'];
    function suffixOf(rest) {
        if (rest === '' || rest === '房務' || rest === '房務部') return '房務';
        if (rest === '回洗' || rest === '回洗部') return '回洗';
        return rest;
    }
    function canonicalDepartment(row) {
        return { hotelKeyword: row.parent, deptName: row.display, building: '' };
    }
    function departmentIdentity(hotel, dept) {
        const name = clean(hotel);
        const department = clean(dept);
        for (const row of departmentAliases) {
            const parent = clean(row.parent);
            const deptName = clean(row.dept);
            const display = clean(row.display);
            const doubled = deptName + deptName;
            const baseRest = clean(row.bases[0]).slice(parent.length);
            const signDept = (row.parentDept ? deptName : baseRest) + deptName;
            const hotelIsBase = row.bases.some(base => clean(base) === name);
            if (hotelIsBase && (department === deptName || department === display || department === doubled)) return canonicalDepartment(row);
            if (name === parent && row.parentDept && (department === deptName || department === doubled || department === display)) return canonicalDepartment(row);
            if (name === parent && !row.parentDept && (department === display || department === signDept)) return canonicalDepartment(row);
            if (!department && (name === parent + signDept || name === parent + doubled || row.bases.some(base => name === clean(base) + deptName))) {
                return canonicalDepartment(row);
            }
        }
        return null;
    }
    function bareParent(hotel) {
        const name = clean(hotel);
        if (name === '承億健身房' || name === '承億休閒') return '承億';
        if (name === '日航休閒中心' || name === '日航休閒') return '日航';
        if (name === '巨蛋一般') return '巨蛋';
        return null;
    }
    function identity(hotel, dept) {
        const name = clean(hotel);
        const department = clean(dept);
        if ((name === '富野' && /^汽旅房務(?:部)?$/.test(department)) ||
            (name === '富野汽旅' && /^(?:房務(?:部)?)?$/.test(department))) {
            return { hotelKeyword: '富野', deptName: '汽旅 房務', building: '' };
        }
        let building = '';
        let rest = '';
        const hotelBuilding = name.match(/^花季([AC])館(.*)$/i);
        if (hotelBuilding) {
            building = hotelBuilding[1].toUpperCase();
            rest = hotelBuilding[2] + department;
        } else if (name === '花季') {
            const deptBuilding = department.match(/^([AC])館(.*)$/i);
            if (deptBuilding) {
                building = deptBuilding[1].toUpperCase();
                rest = deptBuilding[2];
            }
        }
        if (building) return { hotelKeyword: '花季', deptName: building + '館 ' + suffixOf(rest), building };
        return departmentIdentity(hotel, dept);
    }
    function inventoryHotel(hotel) {
        const name = clean(hotel);
        if (/^富野汽旅房務(?:部)?$/.test(name)) return '富野 汽旅 房務';
        const id = identity(name, '');
        if (id && id.building) return '花季' + id.building + '館 ' + id.deptName.replace(/^[AC]館\s*/, '');
        if (id) return id.hotelKeyword + ' ' + id.deptName;
        return hotel;
    }
    function batchKey(hotel, dept) {
        const id = identity(hotel, dept || '');
        if (id && id.building) return '花季' + id.building + '館';
        if (id && FOLDED_PARENTS.includes(id.hotelKeyword)) return id.hotelKeyword;
        return bareParent(hotel);
    }
    function statementParent(hotel) {
        if (/^花季[AC]館/i.test(clean(hotel))) return '花季';
        const id = identity(hotel, '');
        if (id && FOLDED_PARENTS.includes(id.hotelKeyword)) return id.hotelKeyword;
        return bareParent(hotel);
    }
    function logisticsLookupKeywords(hotelKeyword) {
        const name = clean(hotelKeyword);
        if (name === '花季' || /^花季[AC]館/i.test(name)) {
            const out = new Set();
            for (const seed of ['花季', '花季A館', '花季C館', '花季 A館', '花季 C館']) {
                out.add(seed);
                const half = seed.normalize('NFKC');
                out.add(half);
                out.add(half.replace(/[A-Za-z]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0xFEE0)));
            }
            return [...out];
        }
        if (name === '承億' || name === '承億健身房' || name === '承億休閒') {
            return ['承億', '承億健身房', '承億休閒', '承億 健身房', '承億 休閒'];
        }
        if (name === '日航' || name === '日航休閒中心' || name === '日航休閒') {
            return ['日航', '日航休閒中心', '日航休閒', '日航 休閒中心'];
        }
        if (name === '巨蛋' || name === '巨蛋一般') return ['巨蛋', '巨蛋一般', '巨蛋 一般處理'];
        return null;
    }
    function priceLookupLabels(hotel) {
        const name = String(hotel || '').trim();
        if (name === '承億 健身房') return ['承億 健身房 健身房', '承億健身房 健身房'];
        if (name === '承億 休閒') return ['承億 休閒 休閒', '承億休閒 休閒'];
        if (name === '日航 休閒中心') return ['日航 休閒中心 休閒中心', '日航休閒中心 休閒中心'];
        if (name === '日航 休閒中心 特處') return ['日航休閒中心 特處'];
        // 舊價目鍵是「巨蛋 一般 一般處理」。簽收單也寫過「一般清洗」，對帳時仍要找到同一組單價。
        if (name === '巨蛋 一般處理' || name === '巨蛋 一般清洗' || name === '巨蛋一般 一般處理' || name === '巨蛋 一般 一般處理') {
            return ['巨蛋 一般 一般處理', '巨蛋一般 一般處理', '巨蛋 一般處理', '巨蛋 一般清洗'].filter(label => label !== name);
        }
        return [];
    }
    function spacedPrefix(openHotel, storedHotel) {
        const key = String(openHotel || '').trim().normalize('NFKC');
        const text = String(storedHotel || '').trim().normalize('NFKC');
        if (!key || !text) return false;
        if (text === key) return true;
        const next = text.slice(key.length, key.length + 1);
        return text.startsWith(key) && (next === ' ' || next === '\u3000');
    }
    // 查詢用的飯店名。只有已知別名才跨名稱；富野汽旅的回洗不會因此變成富野。
    function queryHotels(hotel, dept) {
        const names = new Set();
        const add = value => {
            const text = String(value || '').trim();
            if (text) names.add(text);
        };
        add(hotel);
        const id = identity(hotel, dept);
        if (!id) return [...names];
        add(id.hotelKeyword);
        if (id.hotelKeyword === '富野' && clean(id.deptName) === '汽旅房務') {
            add('富野');
            add('富野汽旅');
            add('富野 汽旅');
        }
        if (id.hotelKeyword === '花季') {
            add('花季');
            if (id.building) {
                add('花季' + id.building + '館');
                add('花季 ' + id.building + '館');
            }
        }
        if (id.hotelKeyword === '承億' && (clean(id.deptName) === '健身房' || clean(id.deptName) === '休閒')) {
            add('承億');
            add('承億' + id.deptName);
        }
        if (id.hotelKeyword === '日航' && clean(id.deptName).startsWith('休閒中心')) {
            add('日航');
            add('日航休閒中心');
            add('日航休閒');
            add('日航 休閒中心');
        }
        if (id.hotelKeyword === '巨蛋' && clean(id.deptName) === '一般處理') {
            add('巨蛋');
            add('巨蛋一般');
        }
        return [...names];
    }
    // 開啟的飯店是否擁有這筆庫存或物流。相等、空白後的部門，或既有別名才算。
    // 「富野」不是「富野汽旅」的前綴；花季 A/C、承億健身房／休閒、日航休閒中心仍折回母飯店。
    function hotelOwns(openHotel, storedHotel, storedDept) {
        const open = String(openHotel || '').trim();
        const stored = String(storedHotel || '').trim();
        if (!open || !stored) return false;
        if (spacedPrefix(open, stored)) return true;
        const dept = String(storedDept ?? '');
        // 空白部門才沿用「富野汽旅＝汽旅房務」；有寫回洗時不能退回那個空白別名。
        const folded = identity(stored, dept) || (!clean(dept) ? identity(stored, '') : null);
        if (folded && queryHotels(stored, identity(stored, dept) ? dept : '').some(name => clean(name) === clean(open))) return true;
        const parent = statementParent(stored);
        return !!(parent && clean(parent) === clean(open));
    }
    function departmentUnder(openHotel, hotelStr) {
        if (!hotelOwns(openHotel, hotelStr, '')) return '';
        const open = String(openHotel || '').trim().normalize('NFKC');
        const stored = String(hotelStr || '').trim().normalize('NFKC');
        if (stored === open) return '房務';
        if (stored.startsWith(open)) {
            const next = stored.slice(open.length, open.length + 1);
            if (next === ' ' || next === '\u3000') return stored.slice(open.length).trim() || '房務';
        }
        const folded = identity(stored, '');
        if (folded && clean(folded.hotelKeyword) === clean(open)) return folded.deptName || '房務';
        if (folded && folded.building && clean(open) === clean('花季' + folded.building + '館')) {
            return String(folded.deptName || '').replace(new RegExp('^' + folded.building + '館\\s*'), '').trim() || '房務';
        }
        if (folded && clean(folded.hotelKeyword) === '承億' && clean(open) === clean('承億' + folded.deptName)) return '房務';
        if (folded && clean(folded.hotelKeyword) === '日航' && clean(open).startsWith('日航休閒')) return folded.deptName || '房務';
        if (folded && clean(folded.hotelKeyword) === '富野' && clean(open) === '富野汽旅') return '房務';
        return folded?.deptName || '房務';
    }
    function halfwidth(value) {
        return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ');
    }
    function undoubleLabel(dept) {
        const text = halfwidth(dept);
        const parts = text.split(' ').filter(Boolean);
        if (parts.length >= 2 && parts.length % 2 === 0) {
            const mid = parts.length / 2;
            const left = parts.slice(0, mid).join(' ');
            const right = parts.slice(mid).join(' ');
            if (left && left === right) return left;
        }
        return text;
    }
    function canonicalWrite(hotel, dept) {
        const id = identity(hotel, dept);
        if (id) return { hotelKeyword: id.hotelKeyword, deptName: id.deptName, building: id.building || '' };
        return { hotelKeyword: halfwidth(hotel), deptName: undoubleLabel(dept), building: '' };
    }
    function receiptDocId(date, hotelKeyword, deptName) {
        return `${date}_${hotelKeyword}_${deptName}`;
    }
    function toFullwidthLetters(value) {
        return String(value || '').replace(/[A-Za-z]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0xFEE0));
    }
    function variantReceiptIds(date, hotel, dept) {
        const canon = canonicalWrite(hotel, dept);
        const ids = new Set();
        const add = (name, department) => {
            const hotelName = String(name || '').trim();
            const deptName = String(department ?? '');
            if (!date || !hotelName) return;
            const written = canonicalWrite(hotelName, deptName);
            if (written.hotelKeyword !== canon.hotelKeyword || written.deptName !== canon.deptName) return;
            ids.add(receiptDocId(date, hotelName, deptName));
        };
        add(canon.hotelKeyword, canon.deptName);
        add(hotel, dept);
        add(halfwidth(hotel), halfwidth(dept));
        add(canon.hotelKeyword, toFullwidthLetters(canon.deptName));
        add(toFullwidthLetters(canon.hotelKeyword), canon.deptName);
        if (canon.deptName) add(canon.hotelKeyword, `${canon.deptName} ${canon.deptName}`);
        const keywords = logisticsLookupKeywords(canon.hotelKeyword) || [canon.hotelKeyword];
        const tails = [canon.deptName, canon.deptName.split(' ').pop(), '房務', '回洗'];
        for (const keyword of keywords) {
            for (const department of tails) add(keyword, department);
            if (canon.building) {
                add(`${canon.hotelKeyword}${canon.building}館`, '房務');
                add(`${canon.hotelKeyword}${toFullwidthLetters(canon.building)}館`, '房務');
                add(keyword, `${canon.building}館 房務`);
                add(keyword, `${toFullwidthLetters(canon.building)}館 房務`);
            }
        }
        const canonicalId = receiptDocId(date, canon.hotelKeyword, canon.deptName);
        ids.add(canonicalId);
        return { ...canon, canonicalId, ids: [...ids] };
    }
    function chooseReceiptId(date, hotel, dept, existingIds) {
        const plan = variantReceiptIds(date, hotel, dept);
        const existing = new Set(existingIds || []);
        if (existing.has(plan.canonicalId)) return { ...plan, id: plan.canonicalId, existed: true };
        const legacy = plan.ids.find(id => existing.has(id));
        if (legacy) return { ...plan, id: legacy, existed: true };
        return { ...plan, id: plan.canonicalId, existed: false };
    }
    function receiptTime(data) {
        const value = data.signedAt || data.updatedAt || data.timestamp || '';
        if (value && typeof value.toMillis === 'function') return value.toMillis();
        const raw = String(value).replace(/上午\s*/g, 'AM ').replace(/下午\s*/g, 'PM ');
        const parsed = Date.parse(raw);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    function present(value) {
        return value !== undefined && value !== null && String(value).trim() !== '';
    }
    function billedQty(item) {
        const raw = present(item.actualQty) ? item.actualQty : present(item.originalQty) ? item.originalQty : (item.bqQty ?? 0);
        const qty = Number(raw);
        return Number.isFinite(qty) ? qty : NaN;
    }
    let quantityWarnings = [];
    function hasSignature(data) {
        return !!(String(data.clientSig || '').trim() || String(data.driverSig || '').trim());
    }
    // 已簽的正規主單優先（花季半形「A館 房務」、承億「健身房」、日航「休閒中心」）。未簽影子單不能蓋過已簽單。
    function canonicalRank(entry) {
        const hotel = String(entry.data.hotelKeyword || '');
        const dept = String(entry.data.deptName || '');
        const halfwidthMain = hotel.normalize('NFKC') === hotel && dept.normalize('NFKC') === dept
            && clean(hotel) === entry.branch.hotelKeyword && dept === entry.branch.deptName;
        return (hasSignature(entry.data) ? 4 : 0) + (halfwidthMain ? 2 : 0) + (clean(hotel) === entry.branch.hotelKeyword ? 1 : 0);
    }
    function collapse(documents) {
        quantityWarnings = [];
        const result = new Map(), groups = new Map();
        documents.forEach(snapshot => {
            const data = snapshot.data(), branch = identity(data.hotelKeyword, data.deptName);
            if (branch && data.manualDeletedReceipt) return;
            if (!branch) {
                result.set(snapshot.id, snapshot);
                return;
            }
            const key = JSON.stringify([String(data.date), branch.hotelKeyword, branch.deptName]);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push({ snapshot, data, branch });
        });
        for (const entries of groups.values()) {
            const items = new Map(), sources = new Map();
            entries.sort((a, b) => {
                const hotel = a.branch.hotelKeyword;
                if (hotel === '花季' || FOLDED_PARENTS.includes(hotel)) {
                    const rank = canonicalRank(b) - canonicalRank(a);
                    if (rank) return rank;
                } else {
                    const signedFirst = Number(hasSignature(b.data)) - Number(hasSignature(a.data));
                    if (signedFirst) return signedFirst;
                }
                return receiptTime(b.data) - receiptTime(a.data)
                    || String(b.data.timestamp || '').localeCompare(String(a.data.timestamp || ''));
            });
            for (const entry of entries) {
                for (const item of entry.data.items || []) {
                    if (item.deletedInLogistics) continue;
                    const key = clean(item.inventoryItemName || item.itemName);
                    const existing = items.get(key);
                    const unsignedFuyano = entry.branch.hotelKeyword === '富野' && sources.get(key) && !(entry.data.clientSig || entry.data.driverSig);
                    if (existing && entries.length > 1 && !unsignedFuyano && billedQty(existing) !== billedQty(item)) {
                        const hotel = entry.branch.hotelKeyword;
                        if (hotel === '花季' || FOLDED_PARENTS.includes(hotel)) {
                            quantityWarnings.push({
                                date: String(entry.data.date || ''),
                                building: entry.branch.building || '',
                                deptName: entry.branch.deptName,
                                item: item.itemName || item.inventoryItemName || '',
                                keptQty: billedQty(existing),
                                otherQty: billedQty(item),
                            });
                        } else {
                            throw new Error(hotel + ' ' + entry.data.date + ' ' + entry.branch.deptName + '「' + (item.itemName || item.inventoryItemName || '') + '」有兩張單，數量 ' + billedQty(existing) + ' 與 ' + billedQty(item) + ' 不同，請先核對原單再出帳。系統不會自動取其中一張，也不會把數量相加。');
                        }
                    }
                    if (!existing) {
                        items.set(key, item);
                        sources.set(key, !!(entry.data.clientSig || entry.data.driverSig));
                    }
                }
            }
            const selected = entries[0];
            const data = {
                ...selected.data,
                hotelKeyword: selected.branch.hotelKeyword,
                deptName: selected.branch.deptName,
                items: [...items.values()],
            };
            for (const field of ['clientSig', 'driverSig']) {
                data[field] = entries.find(entry => entry.data[field])?.data[field] || '';
            }
            const wrapper = { id: selected.snapshot.id, data: () => data };
            result.set(wrapper.id, wrapper);
        }
        return result;
    }
    function foldForBilling(documents) {
        const map = new Map();
        for (const doc of documents || []) {
            const data = typeof doc.data === 'function' ? doc.data() : doc.data;
            map.set(doc.id, { id: doc.id, data: () => data });
        }
        return [...collapse(map).values()].map(snapshot => ({ id: snapshot.id, data: snapshot.data() }));
    }
    root.FlowerBranch = {
        identity, inventoryHotel, batchKey, statementParent, logisticsLookupKeywords,
        priceLookupLabels, canonicalWrite, receiptDocId, variantReceiptIds, chooseReceiptId,
        queryHotels, hotelOwns, departmentUnder, collapse, foldForBilling, billedQty,
        get quantityWarnings() { return quantityWarnings; },
    };
})(typeof globalThis === 'object' ? globalThis : this);
