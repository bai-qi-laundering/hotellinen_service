// 老闆後台：洗滌單列表、改單、作廢、恢復、退回待折疊。
// 已折疊的改動會在同一筆交易裡先扣回舊的布品登記，再寫入新數量。

import {
    BOSS_ADMIN_SESSION_KEY, WASH_STATUS_FOLDED, WASH_STATUS_PARTIAL, WASH_STATUS_PENDING, WASH_STATUS_VOIDED,
    collectWashItems, washFoldStatus, washItemFoldedQty, washItemRewashQty, washRecordShipped,
} from './wash-config.js';
import { resetOperatorTicks } from './wash-flow.js';
import {
    applyFoldWriteback, formatInventoryChange, moveWashWriteback, reverseWashWriteback,
    washInventoryDocIds,
} from './wash-inventory.js';

export { BOSS_ADMIN_SESSION_KEY, formatInventoryChange };

export function markBossAdminVisit(storage) {
    storage?.setItem?.(BOSS_ADMIN_SESSION_KEY, '1');
}

export function canOpenWashAdmin({ mock = false, storage } = {}) {
    if (mock) return true;
    return storage?.getItem?.(BOSS_ADMIN_SESSION_KEY) === '1';
}

export function washRecordDate(record) {
    return String(record?.washDate || record?.washSignedAt || '').slice(0, 10);
}

export function washSortNewest(a, b) {
    return String(b?.washSignedAt || b?.createdAt || '').localeCompare(String(a?.washSignedAt || a?.createdAt || ''))
        || String(b?.id || '').localeCompare(String(a?.id || ''));
}

export function filterWashRecords(records, {
    start = '', end = '', hotel = '', department = '', status = '',
} = {}) {
    const hotelNeedle = String(hotel || '').trim();
    const deptNeedle = String(department || '').trim();
    const statusNeedle = String(status || '').trim();
    return (records || [])
        .filter(record => record && record.id)
        .filter(record => {
            const date = washRecordDate(record);
            if (start && date && date < start) return false;
            if (end && date && date > end) return false;
            if (hotelNeedle && record.baseName !== hotelNeedle && record.hotel !== hotelNeedle) return false;
            if (deptNeedle && record.department !== deptNeedle) return false;
            if (statusNeedle && record.status !== statusNeedle) return false;
            return true;
        })
        .slice()
        .sort(washSortNewest);
}

export function snapshotWash(record) {
    if (!record) return null;
    return {
        baseName: record.baseName || '',
        department: record.department || '',
        hotel: record.hotel || '',
        items: (record.items || []).map(line => ({
            item: line.item,
            qty: Number(line.qty),
            foldedQty: washItemFoldedQty(record, line),
            rewashQty: washItemRewashQty(line),
            reworkCount: Number(line.reworkCount || 0),
            rewashReason: line.rewashReason || '',
        })),
        status: record.status || '',
        foldDate: record.foldDate || '',
        foldSignedAt: record.foldSignedAt || '',
        foldSignature: record.foldSignature ? '有' : '',
        foldOperatorSignature: (record.foldOperatorSignature || record.foldSignature) ? '有' : '',
        foldShipperSignature: record.foldShipperSignature ? '有' : '',
        voidReason: record.voidReason || '',
        previousStatus: record.previousStatus || '',
    };
}

export function appendAudit(record, entry) {
    const audit = Array.isArray(record?.audit) ? record.audit.slice() : [];
    audit.push({
        at: entry.at,
        actor: entry.actor || '老闆',
        action: entry.action,
        reason: entry.reason || '',
        before: entry.before || snapshotWash(record),
        after: entry.after || null,
        inventoryChanges: entry.inventoryChanges || [],
        warnings: entry.warnings || [],
    });
    return audit;
}

function requireReason(reason) {
    const text = String(reason || '').trim();
    if (!text) throw new Error('請填寫原因');
    return text;
}

function requireActorAt({ actor, at }) {
    if (!at) throw new Error('缺少操作時間');
    return { actor: String(actor || '').trim() || '老闆', at };
}

export function normalizeWashEdit({ baseName, department, hotel, items, qtyByItem }) {
    if (!baseName) throw new Error('請選擇飯店');
    if (!department) throw new Error('請選擇部門');
    if (!hotel) throw new Error('缺少盤點飯店名稱');
    const lines = items?.length ? items : collectWashItems(qtyByItem || {});
    const merged = new Map();
    for (const line of lines) {
        const item = String(line?.item || '').trim();
        const qty = Number(line?.qty);
        if (!item) continue;
        if (!Number.isInteger(qty) || qty < 0) throw new Error('數量必須是 0 或正整數');
        if (qty > 0) merged.set(item, (merged.get(item) || 0) + qty);
    }
    const cleaned = [...merged.entries()].map(([item, qty]) => ({ item, qty }));
    if (!cleaned.length) throw new Error('請至少填一項大於 0 的數量');
    return {
        baseName: String(baseName).trim(),
        department: String(department).trim(),
        hotel: String(hotel).trim(),
        items: cleaned,
    };
}

function sameItems(a, b) {
    const left = (a || []).map(line => `${line.item}:${Number(line.qty)}`).join('|');
    const right = (b || []).map(line => `${line.item}:${Number(line.qty)}`).join('|');
    return left === right;
}

export function washEditUnchanged(wash, next) {
    return wash.baseName === next.baseName
        && wash.department === next.department
        && wash.hotel === next.hotel
        && sameItems(wash.items, next.items);
}

export function inventoryIdsForPlan(wash, nextWash) {
    const ids = new Set(washInventoryDocIds(wash));
    if (nextWash) {
        for (const id of washInventoryDocIds({ ...nextWash, foldDate: wash.foldDate || nextWash.foldDate })) ids.add(id);
    }
    return [...ids];
}

function confirmLines(changes) {
    if (!changes?.length) return ['布品登記：這次不會改數量。'];
    return ['布品登記將改成：', ...changes.map(formatInventoryChange)];
}

export function planPendingEdit({ wash, next, actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status !== WASH_STATUS_PENDING && wash.status !== WASH_STATUS_PARTIAL) throw new Error('只有還沒出貨的單可以這樣改');
    const stamp = requireActorAt({ actor, at });
    const edited = normalizeWashEdit(next);
    if (washEditUnchanged(wash, edited)) throw new Error('沒有變更');
    const previous = new Map((wash.items || []).map(line => [line.item, line]));
    const items = edited.items.map(line => {
        const old = previous.get(line.item);
        if (old && Number(old.qty) === Number(line.qty)) return { ...old, item: line.item, qty: line.qty };
        return { item: line.item, qty: line.qty };
    });
    const after = { ...snapshotWash(wash), ...edited, items };
    return {
        alreadyDone: false,
        inventoryWrites: [],
        inventoryChanges: [],
        warnings: [],
        confirmText: [
            `將修改待折疊洗滌單 ${wash.baseName} ${wash.department}`,
            `飯店／部門：${wash.baseName} ${wash.department} → ${edited.baseName} ${edited.department}`,
            `品項：${(wash.items || []).map(line => `${line.item}×${line.qty}`).join('、')} → ${edited.items.map(line => `${line.item}×${line.qty}`).join('、')}`,
            '這張單還沒折疊，布品登記不會變。',
        ].join('\n'),
        washPatch: {
            ...edited,
            items,
            status: washFoldStatus({ ...wash, ...edited, items, status: WASH_STATUS_PENDING }),
            audit: appendAudit(wash, {
                ...stamp,
                action: '修改待折疊',
                before: snapshotWash(wash),
                after,
            }),
        },
    };
}

export function planVoid({ wash, inventoryById = new Map(), reason, actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status === WASH_STATUS_VOIDED) {
        return { alreadyDone: true, washPatch: null, inventoryWrites: [], inventoryChanges: [], warnings: [], confirmText: '這張單已經作廢。' };
    }
    if (wash.status !== WASH_STATUS_PENDING && wash.status !== WASH_STATUS_PARTIAL && wash.status !== WASH_STATUS_FOLDED) {
        throw new Error('這張單不能作廢');
    }
    const stamp = requireActorAt({ actor, at });
    const voidReason = requireReason(reason);
    let inventoryWrites = [];
    let inventoryChanges = [];
    let warnings = [];
    if (wash.status === WASH_STATUS_FOLDED) {
        const reversed = reverseWashWriteback({ wash, inventoryById });
        inventoryWrites = reversed.writes;
        inventoryChanges = reversed.changes;
        warnings = reversed.warnings;
    }
    const after = {
        ...snapshotWash(wash),
        status: WASH_STATUS_VOIDED,
        voidReason,
        previousStatus: wash.status,
    };
    return {
        alreadyDone: false,
        inventoryWrites,
        inventoryChanges,
        warnings,
        confirmText: [
            `將作廢 ${wash.baseName} ${wash.department}（目前：${wash.status}）`,
            `原因：${voidReason}`,
            wash.status === WASH_STATUS_FOLDED ? confirmLines(inventoryChanges).join('\n') : '這張單還沒折疊，布品登記不會變。',
            warnings.length ? `注意：\n${warnings.join('\n')}` : '',
        ].filter(Boolean).join('\n'),
        washPatch: {
            status: WASH_STATUS_VOIDED,
            deleted: true,
            previousStatus: wash.status,
            voidReason,
            voidedAt: stamp.at,
            voidedBy: stamp.actor,
            audit: appendAudit(wash, {
                ...stamp,
                action: '作廢',
                reason: voidReason,
                before: snapshotWash(wash),
                after,
                inventoryChanges,
                warnings,
            }),
        },
    };
}

export function planUnfolder({ wash, inventoryById = new Map(), reason, actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status === WASH_STATUS_PENDING || wash.status === WASH_STATUS_PARTIAL) {
        return { alreadyDone: true, washPatch: null, inventoryWrites: [], inventoryChanges: [], warnings: [], confirmText: '這張單還沒出貨，布品登記沒有寫入。' };
    }
    if (wash.status !== WASH_STATUS_FOLDED) throw new Error('只有已出貨可以退回');
    const stamp = requireActorAt({ actor, at });
    const undoReason = String(reason || '').trim() || '退回待折疊';
    const reversed = reverseWashWriteback({ wash, inventoryById });
    const keptItems = (wash.items || []).map(line => ({
        ...line,
        foldedQty: line.foldedQty == null ? Number(line.qty) : Number(line.foldedQty),
        operatorSignature: line.operatorSignature || wash.foldOperatorSignature || wash.foldSignature || '',
        operatorSignedAt: line.operatorSignedAt || wash.foldOperatorSignedAt || wash.foldSignedAt || '',
    }));
    const nextStatus = washFoldStatus({ ...wash, status: WASH_STATUS_PARTIAL, items: keptItems, previousStatus: '' });
    const after = {
        ...snapshotWash(wash),
        status: nextStatus === WASH_STATUS_FOLDED ? WASH_STATUS_PARTIAL : nextStatus,
        foldDate: '',
        foldSignedAt: '',
        foldSignature: '',
        foldShipperSignature: '',
    };
    return {
        alreadyDone: false,
        inventoryWrites: reversed.writes,
        inventoryChanges: reversed.changes,
        warnings: reversed.warnings,
        confirmText: [
            `將把 ${wash.baseName} ${wash.department} 退回出貨前，出貨人簽名會清除，布品登記會扣回這次寫入的數量。作業人已折的數量會留著。`,
            confirmLines(reversed.changes).join('\n'),
            reversed.warnings.length ? `注意：\n${reversed.warnings.join('\n')}` : '',
        ].filter(Boolean).join('\n'),
        washPatch: {
            items: keptItems,
            status: after.status,
            foldSignature: wash.foldOperatorSignature || wash.foldSignature || '',
            foldSignedAt: '',
            foldShipperSignature: '',
            foldShipperSignedAt: '',
            foldDate: '',
            audit: appendAudit(wash, {
                ...stamp,
                action: '退回待折疊',
                reason: undoReason,
                before: snapshotWash(wash),
                after,
                inventoryChanges: reversed.changes,
                warnings: reversed.warnings,
            }),
        },
    };
}

export function planFoldedEdit({ wash, next, inventoryById = new Map(), actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status !== WASH_STATUS_FOLDED) throw new Error('只有已折疊可以這樣改');
    const stamp = requireActorAt({ actor, at });
    const edited = normalizeWashEdit(next);
    if (washEditUnchanged(wash, edited)) throw new Error('沒有變更');
    const moved = moveWashWriteback({
        oldWash: wash,
        newWash: { ...wash, ...edited },
        inventoryById,
        signature: wash.foldOperatorSignature || wash.foldSignature,
        timestamp: wash.foldShipperSignedAt || wash.foldSignedAt,
    });
    const after = { ...snapshotWash(wash), ...edited };
    return {
        alreadyDone: false,
        inventoryWrites: moved.writes,
        inventoryChanges: moved.changes,
        warnings: moved.warnings,
        confirmText: [
            `將修改已折疊洗滌單 ${wash.baseName} ${wash.department}`,
            `飯店／部門：${wash.baseName} ${wash.department} → ${edited.baseName} ${edited.department}`,
            `品項：${(wash.items || []).map(line => `${line.item}×${line.qty}`).join('、')} → ${edited.items.map(line => `${line.item}×${line.qty}`).join('、')}`,
            confirmLines(moved.changes).join('\n'),
            moved.warnings.length ? `注意：\n${moved.warnings.join('\n')}` : '',
        ].filter(Boolean).join('\n'),
        washPatch: {
            ...edited,
            audit: appendAudit(wash, {
                ...stamp,
                action: '修改已折疊',
                before: snapshotWash(wash),
                after,
                inventoryChanges: moved.changes,
                warnings: moved.warnings,
            }),
        },
    };
}

export function planRestore({ wash, inventoryById = new Map(), reason, actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (wash.status !== WASH_STATUS_VOIDED) {
        return { alreadyDone: true, washPatch: null, inventoryWrites: [], inventoryChanges: [], warnings: [], confirmText: '這張單沒有作廢。' };
    }
    const stamp = requireActorAt({ actor, at });
    const restoreReason = String(reason || '').trim() || '恢復作廢單';
    const previous = wash.previousStatus === WASH_STATUS_FOLDED
        ? WASH_STATUS_FOLDED
        : wash.previousStatus === WASH_STATUS_PARTIAL ? WASH_STATUS_PARTIAL : WASH_STATUS_PENDING;
    let inventoryWrites = [];
    let inventoryChanges = [];
    let warnings = [];
    if (previous === WASH_STATUS_FOLDED) {
        if (!wash.foldDate) throw new Error('這張已折疊單缺少折疊日期，不能恢復寫回');
        const applied = applyFoldWriteback({
            wash: { ...wash, status: WASH_STATUS_PENDING, deleted: false },
            inventoryById,
            foldSignature: wash.foldOperatorSignature || wash.foldSignature || 'admin-restore',
            foldSignedAt: wash.foldSignedAt || stamp.at,
            foldOperatorSignature: wash.foldOperatorSignature || wash.foldSignature || 'admin-restore',
            foldOperatorSignedAt: wash.foldOperatorSignedAt || wash.foldSignedAt || stamp.at,
            foldShipperSignature: wash.foldShipperSignature || '',
            foldShipperSignedAt: wash.foldShipperSignedAt || '',
            foldDate: wash.foldDate,
            requireShipper: !!wash.foldShipperSignature,
        });
        inventoryWrites = applied.inventoryWrites;
        inventoryChanges = applied.inventoryWrites.map(write => {
            const existing = inventoryById.get(write.id);
            const before = existing ? Number(existing.count || 0) : 0;
            const afterCount = Number(write.data.count || 0);
            return {
                id: write.id,
                date: write.data.date,
                hotel: write.data.hotel,
                item: write.data.item,
                before,
                after: afterCount,
                delta: afterCount - before,
                clamped: false,
            };
        });
    }
    const after = {
        ...snapshotWash(wash),
        status: previous,
        voidReason: '',
        previousStatus: '',
    };
    return {
        alreadyDone: false,
        inventoryWrites,
        inventoryChanges,
        warnings,
        confirmText: [
            `將恢復 ${wash.baseName} ${wash.department}，狀態回到 ${previous}。`,
            previous === WASH_STATUS_FOLDED ? confirmLines(inventoryChanges).join('\n') : '原本是待折疊，布品登記不會變。',
        ].join('\n'),
        washPatch: {
            status: previous,
            deleted: false,
            previousStatus: '',
            voidReason: '',
            voidedAt: '',
            voidedBy: '',
            audit: appendAudit(wash, {
                ...stamp,
                action: '恢復',
                reason: restoreReason,
                before: snapshotWash(wash),
                after,
                inventoryChanges,
                warnings,
            }),
        },
    };
}

export function planResetOperator({ wash, actor, at }) {
    if (!wash) throw new Error('找不到這張洗滌單');
    if (washRecordShipped(wash)) throw new Error('已出貨，請先退回出貨');
    if (wash.status !== WASH_STATUS_PENDING && wash.status !== WASH_STATUS_PARTIAL) throw new Error('這張單不能重設作業人');
    const stamp = requireActorAt({ actor, at });
    const next = resetOperatorTicks(wash);
    return {
        alreadyDone: false,
        inventoryWrites: [],
        inventoryChanges: [],
        warnings: [],
        confirmText: `將清除 ${wash.baseName} ${wash.department} 的作業人已折數量與簽名。重洗中的數量會留著。布品登記不會變。`,
        washPatch: {
            items: next.items,
            status: next.status,
            foldOperatorSignature: '',
            foldOperatorSignedAt: '',
            audit: appendAudit(wash, {
                ...stamp,
                action: '重設作業人',
                before: snapshotWash(wash),
                after: snapshotWash(next),
            }),
        },
    };
}

export function applyAdminPlanToMemory({ wash, inventoryById, plan }) {
    if (!plan || plan.alreadyDone) return { wash, inventoryById };
    const nextInventory = new Map(inventoryById);
    for (const write of plan.inventoryWrites || []) {
        if (write?.data) nextInventory.set(write.id, write.data);
    }
    return {
        wash: { ...wash, ...plan.washPatch },
        inventoryById: nextInventory,
    };
}
