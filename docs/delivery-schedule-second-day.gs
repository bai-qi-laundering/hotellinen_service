// 在原 Apps Script 中，只替換同名的 baiqiReadDeliverySchedules 函式。
// 保留其他程式，儲存後將既有網頁應用程式部署更新至新版本。
// 新增規則「當日打單」（固定收送日可空白）與下拉選單；請一併貼上 baiqiApplyDeliveryRuleDropdown、baiqiSetupDeliveryRuleDropdown，並執行一次 baiqiSetupDeliveryRuleDropdown。
function baiqiReadDeliverySchedules(ss) {
  const sheet = ss.getSheetByName('收送日設定');
  if (!sheet) throw new Error('找不到收送日設定分頁。');
  const rows = sheet.getDataRange().getDisplayValues();
  const headers = rows[0].map(function(v) { return String(v).trim(); });
  const columns = ['飯店', '部門', '固定收送日', '打單日期規則'].map(function(name) {
    const index = headers.indexOf(name);
    if (index < 0) throw new Error('收送日設定缺少欄位：' + name);
    return index;
  });
  const result = [];
  rows.slice(1).forEach(function(row, index) {
    const values = columns.map(function(col) { return String(row[col] || '').trim(); });
    if (values.every(function(v) { return !v; })) return;
    const rule = values[3].normalize('NFKC').replace(/\s+/g, '');
    // 「當日打單」：單據日期就是打單當天，固定收送日可以空白；其他規則四欄都要填。
    const sameDay = rule === '當日打單';
    if (!values[0] || !values[1] || !values[3] || (!sameDay && !values[2])) throw new Error('收送日設定第 ' + (index + 2) + ' 列未填完整。');
    if (!sameDay && rule !== '收件後的下一個收送日' && !/^收件後(?:的)?(?:第|下)(?:2|二|兩)個(?:收送日|工作日)$/.test(rule)) throw new Error('收送日設定第 ' + (index + 2) + ' 列打單日期規則不支援。');
    result.push({hotel: values[0], department: values[1], days: values[2], rule: values[3]});
  });
  return result;
}
// 把「打單日期規則」欄做成下拉選單（手機的 Google 試算表也能點選）。可手動執行一次；已填的內容不會被改，也不會被擋。
function baiqiApplyDeliveryRuleDropdown(sheet) {
  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 4)).getDisplayValues()[0].map(function(v) { return String(v).trim(); });
  const col = headers.indexOf('打單日期規則') + 1;
  if (col < 1) throw new Error('收送日設定缺少欄位：打單日期規則');
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['收件後的下一個收送日', '收件後第二個收送日', '當日打單'], true)
    .setAllowInvalid(true)
    .build();
  sheet.getRange(2, col, Math.max(sheet.getMaxRows() - 1, 1), 1).setDataValidation(rule);
}
function baiqiSetupDeliveryRuleDropdown() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName('收送日設定');
  if (!sheet) throw new Error('找不到收送日設定分頁。');
  baiqiApplyDeliveryRuleDropdown(sheet);
}
