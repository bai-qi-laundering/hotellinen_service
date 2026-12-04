// Statuses the department page (special.html) subscribes to with no date filter.
// boss_admin.html's 特處 tab queries this same list. 已送出 is completed and is
// read by ship date on the office page, and by receivedDate on the admin tab.
// Keep new in-progress statuses here and in departmentReadPlan together.

export const WASH_STATUS = '待洗滌';
export const SPREAD_STATUS = '待撐開';
export const FOLD_STATUS = '待摺疊';
export const REWORK_STATUS = '重工中';
export const SIGNED_STATUS = '已簽名';
export const SENT_STATUS = '已送出';
export const QTY_HOLD_STATUS = '數量不符';

export const SPECIAL_IN_PROGRESS_STATUSES = Object.freeze([
    WASH_STATUS,
    SPREAD_STATUS,
    FOLD_STATUS,
    REWORK_STATUS,
    SIGNED_STATUS,
    QTY_HOLD_STATUS,
]);

// Groups match departmentReadPlan: one query per statuses array, then one for upstream.
// Statuses outside SPECIAL_IN_PROGRESS_STATUSES are dropped so a page cannot
// subscribe to a queue the admin tab does not know about.
export function liveStatusGroups(plan) {
    const allowed = new Set(SPECIAL_IN_PROGRESS_STATUSES);
    const groups = [];
    for (const list of [plan?.statuses, plan?.upstream]) {
        const statuses = [];
        const seen = new Set();
        for (const status of list || []) {
            if (!allowed.has(status) || seen.has(status)) continue;
            seen.add(status);
            statuses.push(status);
        }
        if (statuses.length) groups.push(statuses);
    }
    return groups;
}
