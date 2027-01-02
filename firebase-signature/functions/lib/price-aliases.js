// Shared customer and item aliases for price lookup, migration, and tests.
// Only unambiguous pairs are applied. Ambiguous names are listed, never guessed.

export const CUSTOMER_NAME_ALIASES = [
    { canonical: '高廬', variants: ['高盧'] },
    { canonical: '禾鮨', variants: ['禾鰭'] },
    { canonical: '鴨點棧明誠', variants: ['鴨點棧裕誠'] },
];

export const ITEM_ALIAS_GROUPS = [
    ['足布', '足巾'],
    ['小方巾', '方巾'],
    ['中毛', '中毛巾'],
    ['羽被', '羽毛被'],
];

// Listed for the owner. The resolver does not rewrite these.
export const AMBIGUOUS_NAME_NOTES = [
    '禾鮮：任務文字寫禾鰭→禾鮮，但結帳客戶與稽核對到的系統名是禾鮨。未把禾鮮併入禾鮨或禾鰭。',
    '禾寓與禾鮨是兩間客戶，不互相別名。',
    '富野簽單的床單大／中／小、被套大／中／小，對報價的床單／被套：尺寸不同，不自動對上。',
    '特處中毛、特處羽毛被：品名前有部門字，不當成中毛或羽被。',
    '同一飯店同一部門若同時有方巾與小方巾、或中毛與中毛巾且價錢不同，查別名時列為不明，不猜。',
    '夏登／承億 夏登、雅樂十刻／雅樂林森、旅居文旅一心館／七賢館、秝芯駁二館、好地方六合館：確認畫面用大腦名稱，不在這次價目別名表。',
    '花季 房務與簽單的花季 A館 房務／花季 C館 房務：部門寫法不同，不在這次價目別名表。',
    '癮君子／隱君子、麥當勞：稽核列為名稱或非客戶問題，不自動對價。',
];

function clean(value) {
    return String(value || '').normalize('NFKC').replace(/[\s\u3000]+/g, ' ').trim();
}

export function customerNameVariants(name) {
    const text = clean(name);
    const variants = text ? [text] : [];
    if (!text) return variants;
    for (const row of CUSTOMER_NAME_ALIASES) {
        const names = [row.canonical, ...row.variants];
        for (const from of names) {
            if (text === from || text.startsWith(`${from} `) || text.startsWith(`${from}\u3000`)) {
                for (const to of names) {
                    const next = to + text.slice(from.length);
                    if (next && !variants.includes(next)) variants.push(next);
                }
            }
        }
    }
    return variants;
}

export function itemNameVariants(item) {
    const text = clean(item);
    if (!text) return [];
    const group = ITEM_ALIAS_GROUPS.find(names => names.includes(text));
    if (!group) return [text];
    return [text, ...group.filter(name => name !== text)];
}

export function canonicalCustomerName(name) {
    const text = clean(name);
    for (const row of CUSTOMER_NAME_ALIASES) {
        if (text === row.canonical || row.variants.includes(text)) return row.canonical;
        for (const variant of row.variants) {
            if (text.startsWith(`${variant} `) || text.startsWith(`${variant}\u3000`)) {
                return row.canonical + text.slice(variant.length);
            }
        }
    }
    return text;
}
