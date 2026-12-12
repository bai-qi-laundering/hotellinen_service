const store = new Map(Object.entries(window.__seed || {}));
const listeners = new Set();
const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
const isPlain = v => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => { const o = { ...(a || {}) }; for (const [k, v] of Object.entries(b)) o[k] = isPlain(v) && isPlain(o[k]) ? merge(o[k], v) : v; return o; };
const meta = { fromCache: false, hasPendingWrites: false };
const docSnap = path => ({ id: path.split('/').pop(), ref: { type: 'doc', path, id: path.split('/').pop() }, exists: () => store.has(path), data: () => clone(store.get(path)), metadata: meta });
const match = (q, path, data) => path.startsWith(q.col + '/') && path.split('/').length === 2 && q.wheres.every(w =>
    w.op === '==' ? data[w.f] === w.v : w.op === 'in' ? w.v.includes(data[w.f]) : w.op === '>=' ? data[w.f] >= w.v : w.op === '<=' ? data[w.f] <= w.v : w.op === '<' ? data[w.f] < w.v : true);
const querySnap = q => { const docs = [...store.entries()].filter(([p, d]) => match(q, p, d)).map(([p]) => docSnap(p)); return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f), metadata: meta, docChanges: () => docs.map(d => ({ type: 'added', doc: d })) }; };
const emit = () => listeners.forEach(l => setTimeout(() => l.fire(), 0));
function write(path, data, opts) { store.set(path, opts?.merge ? merge(store.get(path), data) : clone(data)); }
export const memoryLocalCache = () => ({});
export const initializeFirestore = () => ({ fake: true });
export const getFirestore = () => ({ fake: true });
export const collection = (db, name) => ({ type: 'col', name });
export const doc = (db, col, id) => id === undefined ? ({ type: 'doc', path: col, id: col.split('/').pop() }) : ({ type: 'doc', path: `${col}/${id}`, id });
export const where = (f, op, v) => ({ f, op, v });
export const query = (col, ...wheres) => ({ type: 'query', col: col.name, wheres });
export const getDoc = async ref => docSnap(ref.path);
export const getDocFromServer = getDoc;
export const getDocs = async q => querySnap(q.type === 'col' ? { col: q.name, wheres: [] } : q);
export const getDocsFromServer = getDocs;
export const getDocsFromCache = getDocs;
export const setDoc = async (ref, data, opts) => { write(ref.path, data, opts); emit(); };
export const addDoc = async (col, data) => { write(`${col.name}/auto${Math.random()}`, data); emit(); };
export const deleteDoc = async ref => { store.delete(ref.path); emit(); };
export const writeBatch = () => { const ops = []; return { set: (r, d, o) => ops.push(() => write(r.path, d, o)), delete: r => ops.push(() => store.delete(r.path)), commit: async () => { ops.forEach(f => f()); emit(); } }; };
export async function runTransaction(db, fn) {
    const ops = [];
    const tx = { get: async r => docSnap(r.path), set: (r, d, o) => ops.push(() => write(r.path, d, o)), update: (r, d) => ops.push(() => write(r.path, d, { merge: true })), delete: r => ops.push(() => store.delete(r.path)) };
    const result = await fn(tx); ops.forEach(f => f()); emit(); return result;
}
export function onSnapshot(target, ...args) {
    const fns = args.filter(a => typeof a === 'function'), next = fns[0], error = fns[1];
    const l = { fire: () => { try { next(target.type === 'doc' ? docSnap(target.path) : querySnap(target.type === 'col' ? { col: target.name, wheres: [] } : target)); } catch (e) { console.error(e); error?.(e); } } };
    listeners.add(l); setTimeout(() => l.fire(), 0);
    return () => listeners.delete(l);
}
window.__fs = { store, set: (path, data) => { write(path, data); emit(); }, get: path => clone(store.get(path)), runTransaction, doc };
