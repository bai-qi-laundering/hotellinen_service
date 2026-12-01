// 特處辦公室頁的歷史清單。洗滌、撐開、摺疊不使用這個模組。
// 出貨日是 officeSheets 的 shipDate（YYYY-MM-DD）。空白出貨日放最後，其餘最新在前。
// 同一出貨日沿用 officeSheets 的 index（飯店範本順序）。

export function partitionOfficeSheets(entries) {
    const open = [];
    const history = [];
    for (const entry of entries || []) {
        if (entry?.sheet?.sent) history.push(entry);
        else open.push(entry);
    }
    return { open, history };
}

export function groupOfficeHistory(entries) {
    const sorted = (entries || []).slice().sort((a, b) => {
        const left = String(a?.sheet?.shipDate || '');
        const right = String(b?.sheet?.shipDate || '');
        if (left !== right) {
            if (!left) return 1;
            if (!right) return -1;
            return right.localeCompare(left);
        }
        return (a?.index ?? 0) - (b?.index ?? 0);
    });
    const groups = [];
    for (const entry of sorted) {
        const shipDate = String(entry?.sheet?.shipDate || '');
        let group = groups.find(item => item.shipDate === shipDate);
        if (!group) {
            group = { shipDate, entries: [] };
            groups.push(group);
        }
        group.entries.push(entry);
    }
    return groups;
}
