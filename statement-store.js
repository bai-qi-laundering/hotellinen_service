import { statementCustomerKey } from './firebase-signature/functions/lib/logistics-items.js?v=20261129-funo-kisen';
import './scoped-reads.js?v=20261129-funo-kisen';
// 對帳單送件資料：正式路徑寫入 Firestore statement_cases。
// 雲端暫時失敗時先留在這台電腦，下次打開送件中心再補送。

import {
    applyLineRecipient,
    applySentRegistration,
    caseDocumentId,
    collapseCasesByBillingMonth,
    isActiveStatementCase,
    latestVersion,
    mergeBillingMonthDuplicates,
    pickMonthCase,
    publishSnapshot,
    sortCases,
    statementBillingMonth,
    statementDeleteBlockReason,
    statementMatchesHotel,
    statementMonthKey,
} from './statement-case.js?v=20261230-month-dedupe';
import { matchingCombinedAccount, membersOfStatementTarget } from './firebase-signature/functions/lib/statement-groups.js?v=20261125-delete-case';

export const STATEMENT_COLLECTION = 'statement_cases';
export const AUTO_RUN_COLLECTION = 'statement_auto_runs';
export const CASE_CACHE_KEY = 'baiqi_statement_cases_v1';
export const OUTBOX_KEY = 'baiqi_statement_outbox_v1';

function emptyOutbox() {
    return { publishes: [], registers: [], recipients: [] };
}

function readJson(storage, key, fallback) {
    try {
        const raw = storage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function writeJson(storage, key, value) {
    storage.setItem(key, JSON.stringify(value));
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

export function isLogicError(error) {
    return /內容不完整|已經有更新|找不到|先不要登記|沒有這份/.test(String(error?.message || error || ''));
}

function rememberCache(storage, cases, month = '') {
    const previous = month ? readJson(storage, CASE_CACHE_KEY, {}) : {};
    const map = {};
    if (month && previous && typeof previous === 'object') Object.entries(previous).forEach(([id, item]) => { if (statementMonthKey(item?.endDate) !== month) map[id] = item; });
    cases.forEach(item => { if (item?.id) map[item.id] = item; });
    writeJson(storage, CASE_CACHE_KEY, map);
}

function readCache(storage) {
    const map = readJson(storage, CASE_CACHE_KEY, {});
    return Object.values(map || {}).filter(item => item && item.id && item.customerKey);
}

function visibleCases(cases) {
    return (Array.isArray(cases) ? cases : []).filter(isActiveStatementCase);
}

function monthCasesOf(cases, customerKey, endDate) {
    const month = statementBillingMonth(endDate);
    const key = String(customerKey || '').trim();
    return visibleCases(cases).filter(item => String(item.customerKey || '').trim() === key && statementBillingMonth(item) === month);
}

async function readCustomerCases(db, fns, customerKey) {
    if (!fns?.getDocsFromServer || !fns.collection) return [];
    const collectionRef = fns.collection(db, STATEMENT_COLLECTION);
    const target = fns.query && fns.where
        ? fns.query(collectionRef, fns.where('customerKey', '==', String(customerKey || '').trim()))
        : collectionRef;
    const snap = await fns.getDocsFromServer(target);
    return (snap.docs || [])
        .map(row => ({ id: row.id, ...row.data() }))
        .filter(row => row.customerKey && Array.isArray(row.versions));
}

async function persistMonthMerge(db, fns, group, now) {
    const ids = group.map(item => item.id).filter(Boolean);
    if (ids.length < 2) return group[0] || null;
    return fns.runTransaction(db, async tx => {
        const loaded = [];
        for (const id of ids) {
            const snap = await tx.get(fns.doc(db, STATEMENT_COLLECTION, id));
            if (snap.exists()) loaded.push({ id, ...snap.data() });
        }
        const active = monthCasesOf(loaded, group[0].customerKey, group[0].endDate);
        if (active.length < 2) return active[0] || null;
        const merged = mergeBillingMonthDuplicates(active, now);
        const survivor = plain({ ...merged.survivor, id: merged.survivor.id, cloudPending: false });
        tx.set(fns.doc(db, STATEMENT_COLLECTION, survivor.id), survivor);
        for (const loser of merged.superseded) {
            tx.set(fns.doc(db, STATEMENT_COLLECTION, loser.id), plain({ ...loser, id: loser.id, cloudPending: false }));
        }
        return survivor;
    });
}

async function consolidateLoadedCases(db, fns, cases, now = new Date().toISOString()) {
    const collapsed = collapseCasesByBillingMonth(cases, now);
    if (!collapsed.merges.length || !fns?.runTransaction) return { cases: visibleCases(collapsed.cases), merges: collapsed.merges };
    const written = [];
    for (const merge of collapsed.merges) {
        try {
            const survivor = await persistMonthMerge(db, fns, [merge.survivor, ...merge.superseded.map(item => ({ ...item, supersededBy: null }))], now);
            if (survivor) written.push(survivor);
        } catch (error) {
            console.warn('同月重複對帳單尚未寫回雲端，畫面先只顯示合併後的一筆', error);
            written.push(merge.survivor);
        }
    }
    const mergedIds = new Set(collapsed.merges.flatMap(merge => [merge.survivor.id, ...merge.superseded.map(item => item.id)]));
    const untouched = visibleCases(cases).filter(item => !mergedIds.has(item.id));
    return { cases: sortCases([...untouched, ...written]), merges: collapsed.merges };
}

export function createLocalRepository(storage) {
    function read() {
        const map = readJson(storage, CASE_CACHE_KEY, {});
        return map && typeof map === 'object' ? map : {};
    }
    function write(map) {
        writeJson(storage, CASE_CACHE_KEY, map);
    }
    return {
        cloud: false,
        async publish(snapshot, now = new Date().toISOString(), options = {}) {
            const all = read();
            const matches = monthCasesOf(Object.values(all), snapshot.customerKey, snapshot.endDate);
            let existing = pickMonthCase(matches, snapshot.customerKey, snapshot.endDate);
            if (matches.length > 1) {
                const merged = mergeBillingMonthDuplicates(matches, now);
                existing = merged.survivor;
                all[existing.id] = plain({ ...existing, cloudPending: false });
                merged.superseded.forEach(item => { all[item.id] = plain({ ...item, cloudPending: false }); });
            }
            const id = existing?.id || await caseDocumentId(snapshot.customerKey, snapshot.startDate, snapshot.endDate);
            const result = await publishSnapshot(existing || all[id] || null, snapshot, now, options);
            const doc = plain({ ...result.doc, id, cloudPending: false });
            all[id] = doc;
            write(all);
            return { action: result.action, doc, cloud: false };
        },
        async list() {
            const collapsed = collapseCasesByBillingMonth(Object.values(read()));
            if (collapsed.merges.length) {
                const all = read();
                for (const merge of collapsed.merges) {
                    all[merge.survivor.id] = plain({ ...merge.survivor, cloudPending: false });
                    merge.superseded.forEach(item => { all[item.id] = plain({ ...item, cloudPending: false }); });
                }
                write(all);
            }
            return sortCases(visibleCases(Object.values(read())).map(item => ({ ...item, state: item.state, cloudPending: false })));
        },
        async register(id, expectedVersion, format, sentAt) {
            const all = read();
            if (!all[id]) throw new Error('找不到這份帳單，請重新整理。');
            const doc = plain(applySentRegistration(all[id], expectedVersion, format, sentAt));
            all[id] = doc;
            write(all);
            return doc;
        },
        async saveRecipient(id, lineRecipient, now = new Date().toISOString()) {
            const all = read();
            if (!all[id]) throw new Error('找不到這份帳單，請重新整理。');
            const doc = plain(applyLineRecipient(all[id], lineRecipient, now));
            all[id] = doc;
            write(all);
            return doc;
        },
        async remove(id) {
            const all = read();
            if (!all[id]) throw new Error('找不到這份帳單，請重新整理。');
            const reason = statementDeleteBlockReason(all[id]);
            if (reason) throw new Error(reason);
            delete all[id];
            write(all);
        },
    };
}

async function commitPublish(db, fns, snapshot, now, options) {
    let matches = [];
    try {
        matches = monthCasesOf(await readCustomerCases(db, fns, snapshot.customerKey), snapshot.customerKey, snapshot.endDate);
    } catch (error) {
        console.warn('讀取同月既有對帳單失敗，改以原本的案件編號寫入', error);
    }
    const fallbackId = await caseDocumentId(snapshot.customerKey, snapshot.startDate, snapshot.endDate);
    const targetId = pickMonthCase(matches, snapshot.customerKey, snapshot.endDate)?.id || fallbackId;
    const mergeIds = matches.map(item => item.id).filter(id => id && id !== targetId);
    const ref = fns.doc(db, STATEMENT_COLLECTION, targetId);
    return fns.runTransaction(db, async tx => {
        const snap = await tx.get(ref);
        let existing = snap.exists() ? { id: targetId, ...snap.data() } : null;
        if (existing?.supersededBy) existing = null;
        const extras = [];
        for (const id of mergeIds) {
            const extraSnap = await tx.get(fns.doc(db, STATEMENT_COLLECTION, id));
            if (extraSnap.exists()) extras.push({ id, ...extraSnap.data() });
        }
        const activeExtras = monthCasesOf(extras, snapshot.customerKey, snapshot.endDate);
        if (existing && activeExtras.length) {
            const merged = mergeBillingMonthDuplicates([existing, ...activeExtras], now);
            existing = merged.survivor;
            for (const loser of merged.superseded) tx.set(fns.doc(db, STATEMENT_COLLECTION, loser.id), plain({ ...loser, id: loser.id, cloudPending: false }));
        } else if (!existing && activeExtras.length) {
            const merged = mergeBillingMonthDuplicates(activeExtras, now);
            existing = merged.survivor;
            for (const loser of merged.superseded) tx.set(fns.doc(db, STATEMENT_COLLECTION, loser.id), plain({ ...loser, id: loser.id, cloudPending: false }));
        }
        const writeId = existing?.id || targetId;
        const writeRef = fns.doc(db, STATEMENT_COLLECTION, writeId);
        const result = await publishSnapshot(existing, snapshot, now, options);
        if (result.action === 'unchanged' && existing && (result.doc.lineRecipient || '') === (existing.lineRecipient || '') && result.doc.updatedAt === existing.updatedAt && result.doc.startDate === existing.startDate && result.doc.endDate === existing.endDate) {
            return { action: result.action, doc: plain({ ...existing, id: writeId }) };
        }
        const stored = plain({ ...result.doc, id: writeId, cloudPending: false });
        tx.set(writeRef, stored);
        return { action: result.action, doc: stored };
    });
}

export function createFirestoreRepository(db, fns, storage) {
    function outbox() {
        const box = readJson(storage, OUTBOX_KEY, emptyOutbox());
        return {
            publishes: Array.isArray(box.publishes) ? box.publishes : [],
            registers: Array.isArray(box.registers) ? box.registers : [],
            recipients: Array.isArray(box.recipients) ? box.recipients : [],
        };
    }
    function saveOutbox(box) {
        writeJson(storage, OUTBOX_KEY, box);
    }
    async function publishNow(snapshot, now, options) {
        const result = await commitPublish(db, fns, snapshot, now, options);
        const cache = readJson(storage, CASE_CACHE_KEY, {});
        cache[result.doc.id] = result.doc;
        writeJson(storage, CASE_CACHE_KEY, cache);
        return { ...result, cloud: true };
    }
    return {
        cloud: true,
        async publish(snapshot, now = new Date().toISOString(), options = {}) {
            try {
                return await publishNow(snapshot, now, options);
            } catch (error) {
                if (isLogicError(error)) throw error;
                const box = outbox();
                const key = `${snapshot.customerKey}|${statementBillingMonth(snapshot.endDate)}`;
                const next = { key, snapshot, now, options };
                const index = box.publishes.findIndex(item => item.key === key);
                if (index >= 0) box.publishes[index] = next;
                else box.publishes.push(next);
                saveOutbox(box);
                const wrapped = new Error(error?.message || String(error));
                wrapped.queued = true;
                throw wrapped;
            }
        },
        async register(id, expectedVersion, format, sentAt) {
            const ref = fns.doc(db, STATEMENT_COLLECTION, id);
            try {
                const doc = await fns.runTransaction(db, async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists()) throw new Error('找不到這份帳單，請重新整理。');
                    const next = plain(applySentRegistration({ id, ...snap.data() }, expectedVersion, format, sentAt));
                    tx.set(ref, next);
                    return next;
                });
                const cache = readJson(storage, CASE_CACHE_KEY, {});
                cache[id] = doc;
                writeJson(storage, CASE_CACHE_KEY, cache);
                return doc;
            } catch (error) {
                if (isLogicError(error)) throw error;
                const box = outbox();
                box.registers.push({ id, expectedVersion, format, sentAt });
                saveOutbox(box);
                const wrapped = new Error(error?.message || String(error));
                wrapped.queued = true;
                throw wrapped;
            }
        },
        async saveRecipient(id, lineRecipient, now = new Date().toISOString()) {
            const ref = fns.doc(db, STATEMENT_COLLECTION, id);
            try {
                const doc = await fns.runTransaction(db, async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists()) throw new Error('找不到這份帳單，請重新整理。');
                    const next = plain(applyLineRecipient({ id, ...snap.data() }, lineRecipient, now));
                    tx.set(ref, next);
                    return next;
                });
                const cache = readJson(storage, CASE_CACHE_KEY, {});
                cache[id] = doc;
                writeJson(storage, CASE_CACHE_KEY, cache);
                return doc;
            } catch (error) {
                if (isLogicError(error)) throw error;
                const box = outbox();
                box.recipients.push({ id, lineRecipient, now });
                saveOutbox(box);
                const wrapped = new Error(error?.message || String(error));
                wrapped.queued = true;
                throw wrapped;
            }
        },
        async flush() {
            const box = outbox();
            const remain = emptyOutbox();
            for (const item of box.publishes) {
                try { await publishNow(item.snapshot, item.now, item.options || {}); }
                catch (error) { if (!isLogicError(error)) remain.publishes.push(item); }
            }
            for (const item of box.recipients) {
                try { await this.saveRecipient(item.id, item.lineRecipient, item.now); }
                catch (error) {
                    if (!isLogicError(error)) remain.recipients.push(item);
                }
            }
            for (const item of box.registers) {
                try { await this.register(item.id, item.expectedVersion, item.format, item.sentAt); }
                catch (error) { if (!isLogicError(error)) remain.registers.push(item); }
            }
            saveOutbox(remain);
            return remain;
        },
        async remove(id) {
            const ref = fns.doc(db, STATEMENT_COLLECTION, id);
            const runRef = fns.doc(db, AUTO_RUN_COLLECTION, id);
            let removedCase = null;
            try {
                await fns.runTransaction(db, async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists()) throw new Error('找不到這份帳單，請重新整理。');
                    const current = { id, ...snap.data() };
                    removedCase = current;
                    const reason = statementDeleteBlockReason(current);
                    if (reason) throw new Error(reason);
                    const account = matchingCombinedAccount(membersOfStatementTarget(current.customerKey));
                    const memberRefs = [];
                    const periods = new Set([[current.startDate, current.endDate].join('|')]);
                    for (const version of current.versions || []) {
                        if (version?.snapshot?.startDate && version?.snapshot?.endDate) {
                            periods.add([version.snapshot.startDate, version.snapshot.endDate].join('|'));
                        }
                    }
                    if (account) {
                        for (const member of account.members) {
                            for (const period of periods) {
                                const [startDate, endDate] = period.split('|');
                                const memberId = await caseDocumentId(member, startDate, endDate);
                                if (memberId !== id) memberRefs.push(fns.doc(db, AUTO_RUN_COLLECTION, memberId));
                            }
                        }
                    }
                    const runSnap = await tx.get(runRef);
                    const memberSnaps = [];
                    for (const memberRef of memberRefs) memberSnaps.push(await tx.get(memberRef));
                    tx.delete(ref);
                    if (runSnap.exists()) tx.delete(runRef);
                    memberSnaps.forEach((memberSnap, index) => {
                        if (memberSnap.exists() && memberSnap.data()?.combinedCaseId === id) tx.delete(memberRefs[index]);
                    });
                });
            } catch (error) {
                if (!/找不到這份帳單/.test(String(error?.message || error))) throw error;
            }
            try {
                const cache = readJson(storage, CASE_CACHE_KEY, {});
                const cached = cache && typeof cache === 'object' ? cache[id] : null;
                removedCase = removedCase || cached || null;
                if (cache && typeof cache === 'object') {
                    delete cache[id];
                    writeJson(storage, CASE_CACHE_KEY, cache);
                }
                const box = outbox();
                const publishes = [];
                for (const item of box.publishes) {
                    const itemMonth = statementBillingMonth(item.snapshot?.endDate);
                    const sameMonth = item.snapshot?.customerKey === removedCase?.customerKey && itemMonth && itemMonth === statementBillingMonth(removedCase?.endDate);
                    const itemId = await caseDocumentId(item.snapshot?.customerKey, item.snapshot?.startDate, item.snapshot?.endDate);
                    if (itemId !== id && !sameMonth) publishes.push(item);
                }
                box.publishes = publishes;
                box.registers = box.registers.filter(item => item.id !== id);
                box.recipients = box.recipients.filter(item => item.id !== id);
                saveOutbox(box);
            } catch (error) {
                console.warn('帳單已從雲端刪除，但這台電腦的暫存沒清掉', error);
            }
        },
        async list({ skipFlush = false, month = '', keyword = '', customerNames = [] } = {}) {
            let remain = emptyOutbox();
            let cloudError = null;
            if (skipFlush) remain = outbox();
            else {
                try { remain = await this.flush(); }
                catch (error) { cloudError = error; }
            }
            const overlay = async cases => {
                let next = cases.map(item => ({ ...item, cloudPending: false }));
                for (const item of remain.publishes) {
                    const monthMatch = pickMonthCase(next, item.snapshot.customerKey, item.snapshot.endDate);
                    const fallbackId = await caseDocumentId(item.snapshot.customerKey, item.snapshot.startDate, item.snapshot.endDate);
                    const id = monthMatch?.id || fallbackId;
                    const existing = next.find(row => row.id === id) || monthMatch || null;
                    const result = await publishSnapshot(existing, item.snapshot, item.now, item.options || {});
                    const top = latestVersion(result.doc);
                    const serverVersion = existing && top && (existing.versions || []).find(version => version.version === top.version && version.fingerprint === top.fingerprint);
                    const serverHas = !!(serverVersion && (!item.options?.force || serverVersion.createdAt === top.createdAt));
                    next = next.filter(row => row.id !== id);
                    next.push(plain({ ...result.doc, id, cloudPending: !serverHas }));
                }
                for (const item of remain.recipients) {
                    const existing = next.find(row => row.id === item.id);
                    if (!existing) continue;
                    existing.lineRecipient = item.lineRecipient || existing.lineRecipient;
                    existing.cloudPending = true;
                }
                for (const item of remain.registers) {
                    const existing = next.find(row => row.id === item.id);
                    if (!existing) continue;
                    try {
                        const updated = plain(applySentRegistration(existing, item.expectedVersion, item.format, item.sentAt));
                        updated.cloudPending = true;
                        next = next.filter(row => row.id !== item.id);
                        next.push(updated);
                    } catch { /* 版本已經不同，保留雲端那一版 */ }
                }
                return sortCases(next);
            };
            const restrictListedCases = rows => visibleCases(rows).filter(item => (!month || statementMonthKey(item.endDate) === month) && statementMatchesHotel(item, keyword));
            let snap;
            try {
                const collectionRef = fns.collection(db, STATEMENT_COLLECTION);
                if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('結帳月份格式不正確');
                const key = ScopedReads.norm(keyword);
                let customerKeys = null;
                // A month is one endDate range. Hotel text is matched afterwards, so a partial name cannot drop the month.
                if (key && !month) {
                    let matchingKeys = [];
                    if (fns.getDocFromServer) {
                        const config = await fns.getDocFromServer(fns.doc(db, 'inventory_config', 'master_template'));
                        const rows = config.exists() ? (config.data().items || []) : [];
                        matchingKeys = rows.filter(row => [row.baseName, row.hotel, [row.baseName, row.deptName].filter(Boolean).join(' '), statementCustomerKey(row.baseName, row.hotel, row.deptName)].some(name => ScopedReads.norm(name).includes(key))).map(row => statementCustomerKey(row.baseName, row.hotel, row.deptName));
                    }
                    customerNames.push(...readCache(storage).flatMap(row => [row.customerKey, row.customerName]));
                    customerKeys = [...new Set([...matchingKeys, ...customerNames.filter(name => ScopedReads.norm(name).includes(key))].flatMap(ScopedReads.variants))];
                    const aliases = [keyword, statementCustomerKey(keyword, keyword, ''), globalThis.FlowerBranch?.statementParent?.(keyword)].filter(Boolean);
                    for (const value of aliases) for (const variant of ScopedReads.variants(value)) if (!customerKeys.includes(variant)) customerKeys.push(variant);
                }
                const slashMonth = month ? month.replace('-', '/') : '';
                const plans = month
                    ? [
                        fns.query(collectionRef, fns.where('endDate', '>=', `${month}-01`), fns.where('endDate', '<', `${month}-32`)),
                        fns.query(collectionRef, fns.where('endDate', '>=', `${slashMonth}/01`), fns.where('endDate', '<', `${slashMonth}/32`)),
                    ]
                    : customerKeys
                        ? ScopedReads.chunks(customerKeys, 30).map(names => fns.query(collectionRef, fns.where('customerKey', 'in', names)))
                        : [collectionRef];
                const snapshots = [];
                for (const batch of ScopedReads.chunks(plans, 4)) snapshots.push(...await Promise.all(batch.map(target => fns.getDocsFromServer(target))));
                snap = { docs: [...new Map(snapshots.flatMap(s => s.docs).map(row => [row.id, row])).values()] };
            } catch (error) {
                const cached = collapseCasesByBillingMonth(await overlay(readCache(storage)));
                return { cases: restrictListedCases(cached.cases), cloudError: error, fromCache: true };
            }
            const cases = snap.docs
                .map(row => ({ id: row.id, ...row.data() }))
                .filter(row => row.customerKey && Array.isArray(row.versions));
            const loaded = await overlay(cases);
            const consolidated = await consolidateLoadedCases(db, fns, loaded);
            const visible = restrictListedCases(consolidated.cases);
            let cacheError = null;
            try {
                if (month) rememberCache(storage, consolidated.cases.filter(item => !item.cloudPending), month);
                else if (keyword) writeJson(storage, CASE_CACHE_KEY, { ...readJson(storage, CASE_CACHE_KEY, {}), ...Object.fromEntries(visible.filter(item => !item.cloudPending).map(item => [item.id, item])) });
                else rememberCache(storage, consolidated.cases.filter(item => !item.cloudPending), month);
            }
            catch (error) { cacheError = error; console.warn('帳單已從雲端讀取，但本機暫存失敗', error); }
            return { cases: visible, cloudError, cacheError, fromCache: false };
        },
    };
}

