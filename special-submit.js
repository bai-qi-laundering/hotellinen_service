// Submit-path accounting and the Firestore batch used by special.html.
// History events stay { type, time, qty, reason, signature, round }; only the
// signature string changes from a repeated data URL to one shared reference.

export const BATCH_LIMIT = 500;
export const INVENTORY_IN_LIMIT = 10;
export const FIRESTORE_CONNECTIONS = 6;
export const SIGNATURE_MAX_WIDTH = 360;
export const SIGNATURE_MAX_HEIGHT = 120;
export const SIGNATURE_JPEG_QUALITY = 0.55;
export const PENDING_SIGNATURE = '\u0000pending-signature';

const SIGNATURE_FIELDS = ['foldSignature', 'officeSignature', 'washSignature', 'spreadSignature', 'returnSignature', 'signature'];

export function signatureScale(width, height, maxWidth = SIGNATURE_MAX_WIDTH, maxHeight = SIGNATURE_MAX_HEIGHT) {
    const w = Math.max(1, Number(width) || 1);
    const h = Math.max(1, Number(height) || 1);
    const scale = Math.min(1, maxWidth / w, maxHeight / h);
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
        scale,
    };
}

export function signatureObjectPath(date, id, kind, stamp) {
    const safe = String(id || 'sheet').replace(/[^\w.-]+/g, '_');
    return `special_signatures/${date}/${safe}_${kind}_${stamp}.jpg`;
}

export function chunkList(items, size) {
    const list = items || [];
    const step = Math.max(1, size | 0);
    const chunks = [];
    for (let index = 0; index < list.length; index += step) chunks.push(list.slice(index, index + step));
    return chunks;
}

function waves(requests) {
    if (!requests) return 0;
    return Math.ceil(requests / FIRESTORE_CONNECTIONS);
}

function emptyPlan() {
    return {
        requests: 0,
        serial: 0,
        specialReads: 0,
        inventoryReads: 0,
        inventoryQueries: 0,
        commits: 0,
        uploads: 0,
        urlLookups: 0,
        sheetReads: 0,
        templateReads: 0,
        templateWrites: 0,
    };
}

// Counts the RPCs the old special.html submit path awaited.
// Transaction gets are Promise.all'd, so the phone runs about 6 long-polls at a time.
export function legacySubmitPlan(scenario) {
    const items = Math.max(0, scenario.items || 0);
    const inventory = Math.max(0, scenario.inventory || 0);
    const nameChanges = Math.max(0, scenario.nameChanges || 0);
    const templateChanged = !!scenario.templateChanged;
    const plan = emptyPlan();
    if (scenario.kind === 'office-open') {
        plan.specialReads = nameChanges;
        plan.commits = nameChanges ? 1 : 0;
        plan.sheetReads = 1;
        plan.templateWrites = templateChanged ? 1 : 0;
        plan.templateReads = templateChanged ? 1 : 0;
        plan.requests = (nameChanges ? nameChanges + 1 : 0) + plan.sheetReads + plan.templateWrites + plan.templateReads;
        plan.serial = plan.requests;
        return plan;
    }
    if (scenario.kind === 'office-send') {
        const nameRequests = nameChanges ? nameChanges + 1 : 0;
        plan.specialReads = nameChanges + items;
        plan.inventoryReads = inventory;
        plan.commits = 1 + (nameChanges ? 1 : 0);
        plan.uploads = 1;
        plan.urlLookups = 1;
        plan.templateReads = 1;
        plan.requests = nameRequests + plan.templateReads + plan.uploads + plan.urlLookups + items + inventory + 1;
        plan.serial = nameRequests + plan.templateReads + plan.uploads + plan.urlLookups + waves(items + inventory) + 1;
        return plan;
    }
    plan.specialReads = items;
    plan.commits = items ? 1 : 0;
    plan.requests = items + plan.commits;
    plan.serial = waves(items) + plan.commits;
    return plan;
}

// Critical path after this change. Office catalog refresh is not included:
// it runs after the page loads and does not block the button.
export function submitPlan(scenario) {
    const items = Math.max(0, scenario.items || 0);
    const inventory = Math.max(0, scenario.inventory || 0);
    const extraNames = Math.max(0, scenario.extraNames || 0);
    const upload = scenario.upload !== false;
    const plan = emptyPlan();
    if (scenario.kind === 'office-open') return plan;
    if (!items && !inventory && !extraNames) return plan;
    const writes = items + inventory + extraNames;
    plan.commits = Math.ceil(writes / BATCH_LIMIT);
    plan.uploads = upload ? 1 : 0;
    plan.urlLookups = upload ? 1 : 0;
    if (scenario.kind === 'office-send') {
        plan.inventoryQueries = inventory ? Math.ceil(inventory / INVENTORY_IN_LIMIT) : 0;
        plan.inventoryReads = inventory;
        plan.requests = plan.uploads + plan.urlLookups + plan.inventoryQueries + plan.commits;
        plan.serial = Math.max(plan.uploads + plan.urlLookups, waves(plan.inventoryQueries)) + plan.commits;
        return plan;
    }
    plan.requests = plan.uploads + plan.urlLookups + plan.commits;
    plan.serial = plan.uploads + plan.urlLookups + plan.commits;
    return plan;
}

export function stampSignature(targets, from, to) {
    for (const doc of targets || []) {
        if (!doc || typeof doc !== 'object') continue;
        for (const field of SIGNATURE_FIELDS) {
            if (doc[field] === from) doc[field] = to;
        }
        for (const event of doc.history || []) {
            if (event && event.signature === from) event.signature = to;
        }
        for (const edit of doc.edits || []) {
            for (const side of [edit && edit.before, edit && edit.after]) {
                if (side && side.foldSignature === from) side.foldSignature = to;
            }
        }
    }
    return targets;
}

export async function commitBatches(db, ops, deps) {
    const list = ops || [];
    if (!list.length) return 0;
    if (!deps || typeof deps.writeBatch !== 'function' || typeof deps.doc !== 'function') {
        throw new Error('批次寫入需要 Firestore writeBatch');
    }
    const chunks = chunkList(list, BATCH_LIMIT);
    for (const chunk of chunks) {
        const batch = deps.writeBatch(db);
        for (const op of chunk) {
            const ref = deps.doc(db, op.collection, op.id);
            if (op.merge) batch.set(ref, op.data, { merge: true });
            else batch.set(ref, op.data);
        }
        await batch.commit();
    }
    return chunks.length;
}

export function inventoryQueryGroups(ids) {
    return chunkList([...new Set((ids || []).filter(Boolean))], INVENTORY_IN_LIMIT);
}

export async function readInventoryById(ids, deps) {
    const groups = inventoryQueryGroups(ids);
    const found = new Map();
    if (!groups.length) return found;
    const snaps = await Promise.all(groups.map(group => deps.getDocsFromServer(
        deps.query(deps.collection(deps.db, 'inventory_records'), deps.where(deps.documentId(), 'in', group)),
    )));
    for (const snap of snaps) snap.forEach(docSnap => found.set(docSnap.id, docSnap.data()));
    return found;
}
