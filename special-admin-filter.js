// Read filters for the admin 特處 tab. Nothing here is used when writing inventory.
//
// Hotel names are normalized the same way the department page searches:
// NFKC (fullwidth letters and digits become halfwidth), spaces removed, lowercased.
//
// Prefix families are a read filter only. Selecting 「巨蛋（含 巨蛋一般）」 includes
// every stored hotel whose normalized name starts with 巨蛋. The same rule applies
// to any base name, with no hotel hardcoded. 「只看 巨蛋」 stays exact, so customers
// whose names are prefixes of each other can still be separated.
// Inventory writes must keep doing that: InventoryHotel.belongs('巨蛋', '巨蛋一般 …')
// is false, and FlowerBranch.hotelOwns('巨蛋', '巨蛋一般') is false. Those modules
// are not used here on purpose — hotelOwns would hide 巨蛋一般 when 巨蛋 is selected.
//
// Completed rows (已送出) stay inside the receivedDate range. In-progress rows
// (the shared status list, and not deleted) are kept even when the date is older.

import { SPECIAL_IN_PROGRESS_STATUSES } from './special-status.js';

export function normalizeSpecialName(value) {
    return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export function normalizeSpecialItem(value) {
    return normalizeSpecialName(value).replace(/^(特處)+/, '');
}

export function decodeHotelChoice(value) {
    const text = String(value || '');
    if (text.startsWith('family:')) return { mode: 'family', name: text.slice('family:'.length) };
    if (text.startsWith('exact:')) return { mode: 'exact', name: text.slice('exact:'.length) };
    return { mode: '', name: '' };
}

function uniqueNames(names) {
    const byKey = new Map();
    for (const raw of names || []) {
        const name = String(raw ?? '').trim();
        const key = normalizeSpecialName(name);
        if (!key || byKey.has(key)) continue;
        byKey.set(key, name);
    }
    return [...byKey.entries()].map(([key, name]) => ({ key, name }));
}

function extensionLabel(entries, key) {
    const listed = entries
        .filter(entry => entry.key !== key && entry.key.startsWith(key))
        .map(entry => entry.name)
        .sort((a, b) => a.localeCompare(b, 'zh-Hant'));
    if (!listed.length) return '';
    if (listed.length <= 3) return listed.join('、');
    return `${listed.length} 個分店`;
}

// Dropdown choices. A name that is a normalized prefix of another name gets a
// family option plus a 「只看」 option. Names with no prefix relative are a single
// exact option, so the list stays the plain hotel name.
export function specialHotelChoices(names) {
    const entries = uniqueNames(names);
    const isExtension = entry => entries.some(other => other.key !== entry.key && other.key.length < entry.key.length && entry.key.startsWith(other.key));
    const roots = entries
        .filter(entry => !isExtension(entry))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
    const choices = [];
    for (const root of roots) {
        const members = entries
            .filter(entry => entry.key === root.key || entry.key.startsWith(root.key))
            .sort((a, b) => a.key.length - b.key.length || a.name.localeCompare(b.name, 'zh-Hant'));
        const grouped = members.length > 1;
        for (const member of members) {
            const extra = extensionLabel(entries, member.key);
            if (extra) {
                choices.push({
                    value: `family:${member.name}`,
                    label: `${member.name}（含 ${extra}）`,
                    group: root.name,
                    mode: 'family',
                    name: member.name,
                });
            }
            choices.push({
                value: `exact:${member.name}`,
                label: grouped ? `只看 ${member.name}` : member.name,
                group: grouped ? root.name : '',
                mode: 'exact',
                name: member.name,
            });
        }
    }
    return choices;
}

export function specialHotelMatches(stored, selected) {
    const choice = decodeHotelChoice(selected);
    if (!choice.mode) return true;
    const storedKey = normalizeSpecialName(stored);
    const selectedKey = normalizeSpecialName(choice.name);
    if (!storedKey || !selectedKey) return false;
    if (choice.mode === 'exact') return storedKey === selectedKey;
    if (choice.mode === 'family') return storedKey === selectedKey || storedKey.startsWith(selectedKey);
    return false;
}

export function specialItemChoices(rows) {
    const byKey = new Map();
    for (const row of rows || []) {
        for (const field of ['item', 'officeName']) {
            const raw = String(row?.[field] ?? '').trim();
            const key = normalizeSpecialItem(raw);
            if (!key) continue;
            // Prefer the 特處 display name, then the item field over officeName.
            const score = (/^特處/.test(raw) ? 4 : 0) + (field === 'item' ? 2 : 0);
            const prev = byKey.get(key);
            if (!prev || score > prev.score || (score === prev.score && raw.localeCompare(prev.value, 'zh-Hant') < 0)) {
                byKey.set(key, { value: raw, label: raw, score });
            }
        }
    }
    return [...byKey.values()]
        .map(({ value, label }) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hant'));
}

export function specialItemMatches(row, selected) {
    if (!selected) return true;
    const needle = normalizeSpecialItem(selected);
    if (!needle) return true;
    return [row?.item, row?.officeName].some(value => normalizeSpecialItem(value) === needle);
}

export function isSpecialInProgress(row, statuses = SPECIAL_IN_PROGRESS_STATUSES) {
    return !!row && !row.deleted && statuses.includes(row.status);
}

// Same string compare the admin tab already used for receivedDate.
export function receivedInRange(row, start, end) {
    const date = String(row?.receivedDate || '');
    if (start && date < start) return false;
    if (end && date > end) return false;
    return true;
}

export function mergeSpecialDocs(groups) {
    const map = new Map();
    for (const group of groups || []) {
        for (const doc of group || []) {
            if (!doc || doc.id == null || doc.id === '' || map.has(doc.id)) continue;
            map.set(doc.id, doc);
        }
    }
    return [...map.values()];
}

function byReceivedDate(a, b) {
    return String(b.receivedDate || '').localeCompare(String(a.receivedDate || ''))
        || String(a.hotel || '').localeCompare(String(b.hotel || ''), 'zh-Hant')
        || String(a.id || '').localeCompare(String(b.id || ''));
}

// outside: in progress, receivedDate outside the range (why an older row is visible).
// inside: anything in the receivedDate range, in progress or already sent.
export function partitionSpecialRows(rows, { start = '', end = '', hotel = '', item = '' } = {}) {
    const seen = new Set();
    const outside = [];
    const inside = [];
    for (const row of rows || []) {
        if (!row || row.deleted) continue;
        if (row.id != null && row.id !== '') {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
        }
        if (!specialHotelMatches(row.hotel, hotel)) continue;
        if (!specialItemMatches(row, item)) continue;
        const open = isSpecialInProgress(row);
        const ranged = receivedInRange(row, start, end);
        if (open && !ranged) outside.push(row);
        else if (ranged) inside.push(row);
    }
    outside.sort(byReceivedDate);
    inside.sort(byReceivedDate);
    return { outside, inside };
}
