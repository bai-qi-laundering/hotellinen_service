# 價格總表作為結帳單價來源

老闆已同意把 Google 試算表「價格總表」當作百麒系統後台的單價來源。這份說明寫讀寫方式、遷移腳本、結帳順序，以及還要老闆決定的事。

## 試算表怎麼讀、怎麼寫

試算表 ID：`1AI3RjKdCf5jtLYn7jJf2bYo9e_yaDUdQk7nklzsooBk`，分頁「價格總表」。欄位是飯店名稱、部門分類、品項名稱、單價、生效日。

**讀取（結帳頁與 Cloud Functions 現況）**  
`finance.html` 與 `autoStatementOnBillingDay` 都呼叫既有 Apps Script：

`GET https://script.google.com/macros/s/AKfycbxkUiqCGa85QiI8P91p4DEnd6exOuQ4VnBt4r-hrrQHImE-3Bg0KO3yVR3_EbG5yHovtA/exec?action=getFinanceMasterData`

回傳 `prices` 二維陣列。這支 `doGet` 只讀。結帳頁批次儲存會用 `doPost` `type: financePrices` 寫入價格總表，部署 Apps Script 後才會生效。

**寫入（companybrain 正式報價同步的既有做法）**  
companybrain 不用 Apps Script 寫價。它用服務帳戶 `GOOGLE_SA_JSON`／`GOOGLE_SA_JSON_B64` 呼叫 Google Sheets API v4：

`POST https://sheets.googleapis.com/v4/spreadsheets/{id}/values/'價格總表'!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`

只在最後附加新列，不改舊列。服務帳戶必須是該試算表的編輯者。

本 repo 的遷移腳本沿用同一套寫入：附加新列；空白單價儲存格則先重讀該列 D 欄，確認仍是空白後才 `PUT`（只填空白，不改已有數字）。

## 遷移腳本

預設只預覽，不寫試算表、不寫 Firestore。

```bash
# 服務帳戶 JSON 放在環境變數，或把 JSON 檔路徑放進 GOOGLE_SA_JSON
export GOOGLE_SA_JSON="$(cat /path/to/service-account.json)"
node firebase-signature/functions/scripts/migrate-prices-to-sheet.mjs --out ./price-migrate-report
```

沒有服務帳戶時，可用已匯出的檔：

```bash
node firebase-signature/functions/scripts/migrate-prices-to-sheet.mjs \
  --sheet-json prices.json --custom-json custom.json --effective-json effective.json
```

報告：`report.json`、`report.csv`、`summary.txt`（繁中摘要）。

確認後才可寫入（本次開發沒有執行）：

```bash
node firebase-signature/functions/scripts/migrate-prices-to-sheet.mjs --apply
```

規則：

- `custom_prices`：試算表已有相同未標日期價錢就略過；價錢不同列為衝突、不覆寫；該列空白就填入空白格；沒有這一列就附加未標日期列。
- `finance_effective_prices`：附加有生效日的新列。同一生效日已有不同價錢則列為衝突。
- 不刪列、不改已有非空白價錢。

選擇填空白格，是因為那一列已經是這個客戶／部門／品項。再附加一列會留下空白列，之後容易被填成另一個價錢。`custom_prices` 沒有生效日，所以沒有對應列時附加未標日期列，才能保留今天的行為。

結帳頁「價格總表遷移預覽」會先重讀價格總表與 `finance_effective_prices`，再產生同一份預覽，不能寫入。

## 結帳順序

1. 客衣部門的試算表「統一折扣」
2. 有生效日、且生效日 ≤ 出貨日的最新一列。價格總表與 Firebase `finance_effective_prices` 一起比日期；同一天以財務頁存檔為準。只有價格總表生效日比較晚、而且仍 ≤ 出貨日，才會蓋過那次存檔。未標日期的舊列當作一直有效，直到出現較晚的生效日。飯店、部門、品項比對前會去掉前後空白，並把全形／半形空白收成同一個。
3. 價格總表未標日期的單價
4. 過渡期：Firebase `custom_prices`
5. 簽單上的手動改價、已存單價（沒有該日生效列時）
6. 仍沒有價錢 → 「單價尚未取得」，不以 0 元出帳

`PRICE_FIREBASE_FALLBACK` 預設 `true`。價格總表補齊後改成 `false`，就不再讀 Firebase 價目。

價錢來自 Firebase 過渡備援時，結帳頁該列顯示「舊價目」。

對帳單 Cloud Functions 使用同一支 `price-catalog.js`。

## 手動改價

結帳頁改某一天的單價後，「批次儲存」會：

1. 寫入 `inventory_config/finance_effective_prices`，生效日是該筆出貨日。
2. 請 Apps Script `doPost` `type: financePrices` 把同一列寫進「價格總表」（欄位：飯店、部門、品項、價格、啟用日）。同一天再存一次會改那一列的價格，不另加衝突列。
3. 清掉財務頁價格快取，再重讀價格總表。

生效日用出貨日，不是按下儲存的當天。這樣月結時改 12 月的單價，12 月對帳單才會用新價格。該日之前的出貨維持舊價。

價格總表寫入需要把更新後的 Apps Script 部署到現有網頁應用程式。還沒部署時，儲存仍會寫 Firebase；同一天或更早的價格總表列不會蓋過這次存檔，所以已存進 Firebase 的新價格也能出帳。

## 名稱別名

共用表在 `firebase-signature/functions/lib/price-aliases.js`。

客戶：高盧→高廬、禾鰭→禾鮨、鴨點棧裕誠→鴨點棧明誠。  
任務文字寫禾鰭→禾鮮；系統與稽核的客戶名是禾鮨。禾鮮沒有自動對上。

品項（只有完全同名找不到價錢時才試）：足布↔足巾、小方巾↔方巾、中毛↔中毛巾、羽被↔羽毛被。兩邊都有且價錢不同、或別名對到兩個不同價錢，就當作沒找到，不猜。

不自動處理：富野床單／被套尺寸、特處中毛、花季 A／C 館部門寫法、夏登、雅樂分館等。見別名檔裡的 `AMBIGUOUS_NAME_NOTES`。

## 部署

合併後要重新部署會產對帳單的函式：

```bash
npx --yes firebase-tools@latest deploy --only functions:signature-statements:autoStatementOnBillingDay --project hotel-inventory-3a1ad
```

財務頁是靜態檔，更新 GitHub Pages 上的 `finance.html` 與 `price-catalog.js` 即可。自動結帳要重部署 `autoStatementOnBillingDay`。價格總表寫入還要把 `docs/hotellinen-apps-script.gs` 部署到現有 Apps Script。`sendStatementEmail` 與 `issueStatementInvoice` 只處理已產生的帳單，不必為這次改價重部署。先跑遷移預覽、處理衝突，再考慮關掉 Firebase 備援。

## 要請老闆決定

1. 遷移預覽裡「試算表已有不同價錢」的衝突，要以試算表還是 Firebase 為準。
2. 禾鰭要對禾鮨還是禾鮮。
3. 結帳頁手動改價已改為寫入價格總表；Apps Script 部署後即可從財務頁存檔。
4. 何時把 `PRICE_FIREBASE_FALLBACK` 改成 `false`。
5. 富野尺寸品項、花季館別、各分館確認畫面名稱，要不要另做別名。
