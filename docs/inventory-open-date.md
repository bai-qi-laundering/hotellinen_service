# 盤點開放日期（簽收後才開下一張單）

## 規則

- 一間實體飯店一批。花季 A館、C館各一批；承億休閒、承億健身房跟承億同一批；日航休閒跟日航同一批。
- 「收送日設定」單獨列出的非房務部門自成一批（例如驛館法餐、特處）。
- 巨蛋一般跟巨蛋同一批（巨蛋一般不一定每天有，日期跟著巨蛋）。
- 富野汽旅、富野制服跟富野同一批（富野汽旅的物流單本來就寫在富野底下）。
- 特處（好六、花季、H2O、驛館、捷中正）：各自一批、照自己的收送日算日期，但飯店本身被簽收時也一起開下一批。
- H2O 只看司機簽名：飯店方（各部門）先簽不算結單，司機簽名後 H2O（和 H2O 特處）才開下一批；撤銷司機簽名才退回。
- 不受鎖、現場照舊可選日期：H2O、花季的制服；雅樂十刻、雅樂廚苑（沒有固定收送）。
- 每一批同一時間只有一張開放的單。現場只能寫入這個日期，日期選擇器鎖住。
- 物流簽收（飯店或司機任一方的簽名出現）後，雲端函式自動開下一批：
  - 一般飯店：依「收送日設定」算下一個收送日；沒有設定時沿用原本的當天／前一天／隔天規則。
  - 喜達絲：簽收日的隔天。
- 物流單有品項但兩天沒人簽：單據日期後兩天的 12:05（台北）自動結單，開下一批。
- 這一天沒有收東西（整張單沒有數量）：
  - 現場按「🚫 本日無收回」並確認：不需簽名，雲端 `inventoryOpenDateNoPickup` 把開放日期改成下一個收送日（日期算法與簽收相同，禾寓／高廬／禾鮨週一照樣跳過）。這天已經有任何數量時會被拒絕。只記錄批次狀態的 `noPickupDate`，不建立物流單、不寫 0 的盤點。
  - 沒人按：開放日期是昨天、今天中午（12:05 排程，或現場頁過了中午開啟時）整批沒有任何數量（沒紀錄或全部是 0），就自動改開下一個收送日（來源「空單推進」）。有數量的單不動；捷中正（隔天才盤點）不套用這條，仍照「超過一天才過期」。
- 老闆頁改日期：先問要不要把已填的數量一起搬（取消＝只改日期，數量留在原日期）。全部是 0 的單預設留在原日期。新日期已有資料（數量、簽名、備註）、舊物流單已簽收、新物流單已簽收或已有該品項數量時一律拒絕，整批都不動。
- 簽收單被刪除或簽名被撤銷：雲端自動退回到那張單的日期。下一批已經有人填數量時不自動退回，老闆頁會標示「待核對」。
- 老闆頁「盤點明細後台」→「🔒 盤點開放日期」：查看、修改每一批的開放日期。修改時，這批已填的數量和物流單品項會一起搬到新日期。

## 資料

| 位置 | 內容 | 誰寫 |
|---|---|---|
| `inventory_config/open_dates` | `batches.{批次}`：`openDate`、`latestSignedReceiptDate`、`openSetBy`、`needsReview` | 雲端函式、老闆頁 |
| `inventory_batch_states/{批次}` | 同上，加上 `previousSignedReceiptDate`（撤銷時退回用）、`openStartedAt`（第一筆數量寫入時間）、`noPickupDate`／`noPickupAt`（本日無收回或空單推進的日期） | 雲端函式、老闆頁；盤點頁只寫 `openStartedAt` |

批次 ID：實體飯店（`驛館`、`花季A館`）；自成一批的部門是 `飯店__部門`（`驛館__法餐`）。

## 讀取量

- 盤點頁：首頁開啟時監聽 `open_dates` 一份文件，日期有變才再讀一次。開飯店 0 次讀取。存數量時在原本的交易裡多讀 1 份批次狀態（與其他讀取同時進行，不多等）。
- 簽收頁：不再讀寫批次狀態。
- 雲端函式：物流單沒有簽名變化的寫入（改數量、備註）不讀 Firestore。簽名出現時讀批次狀態和收送日設定（設定快取 5 分鐘）。撤銷簽名時多讀當天的物流單。
- 每日自動結單：讀 1 份摘要；有到期批次時，每個到期日期讀一次當天物流單。

## 部署（需要能管理 `hotel-inventory-3a1ad` 的電腦）

**順序很重要：先部署雲端函式、跑初始化，最後才合併網頁。** 網頁先上線而函式還沒部署，現場會打不開單。

1. 取得程式並跑測試：

   ```bash
   git clone https://github.com/bai-qi-laundering/hotellinen_service.git
   cd hotellinen_service
   git checkout claude/inventory-signature-date-perf-il2crb
   npm test
   cd firebase-signature
   npm --prefix functions install
   ```

2. 部署兩個新函式（只部署這兩個，不動對帳單與電子發票函式）：

   ```bash
   npx --yes firebase-tools@latest deploy --only functions:signature-statements:inventoryOpenDateOnReceipt,functions:signature-statements:inventoryOpenDateAutoClose --project hotel-inventory-3a1ad
   ```

   第一次部署 Firestore 觸發的函式時，CLI 可能會詢問是否啟用 Eventarc 等 API，回答 yes。
   函式地區沿用 `SIGNATURE_FUNCTION_REGION`（預設 `asia-east1`），必須和 Firestore 資料庫的位置一致；不一致時部署會失敗並顯示資料庫位置，改 `.env.hotel-inventory-3a1ad` 的地區後再部署。

3. 初始化開放日期。先只看結果（不寫入）：

   ```bash
   gcloud auth application-default login
   cd functions
   node scripts/init-open-dates.mjs
   ```

   核對輸出：
   - `open`：每一批算出的開放日期。`hasEntries: true` 表示這批已經有人填了數量。
   - `conflicts`：同一批有多個未結日期，不會自動寫入，部署後到老闆頁設定。
   - `noSignedReceipt`：近 30 天沒有簽收單，不會寫入，部署後到老闆頁設定。

   沒問題再寫入：

   ```bash
   node scripts/init-open-dates.mjs --apply
   ```

4. 到 Firebase 主控台確認 `inventory_config/open_dates` 已建立。

5. 把分支合併到 main，讓盤點頁、簽收頁、老闆頁上線。

6. 打開老闆頁「🔒 盤點開放日期」，把顯示「未設定」或「待核對」的批次補上日期。未設定的飯店，現場會被擋住不能開單。

## 查看記錄

```bash
npx --yes firebase-tools@latest functions:log --only inventoryOpenDateOnReceipt --project hotel-inventory-3a1ad
npx --yes firebase-tools@latest functions:log --only inventoryOpenDateAutoClose --project hotel-inventory-3a1ad
```

`inventory_open_date`：簽收後開了下一批或退回。`inventory_auto_close`：每日自動結單結果。`inventory_no_pickup`：現場按本日無收回。`inventory_auto_close_empty`：昨天的空單自動開下一批。

## 還原

把 main 上的合併還原（revert），網頁回到舊流程。兩個函式可以留著，舊網頁不讀 `open_dates`；函式也會同步寫入舊網頁讀的 `lockedDate`。

## Firestore 安全規則

這次沒有改安全規則。盤點頁和老闆頁沒有登入，安全規則分不出老闆和現場，所以日期檢查放在盤點存檔的交易裡：寫入前讀批次狀態，日期不等於開放日期就拒絕。

## 收送日設定的「當日打單」規則

收送日設定（Google 試算表分頁）的「打單日期規則」欄現在有三個選項（下拉選單）：

- 收件後的下一個收送日（空白也視為這個）：單據日期 = 打單日之後的下一個固定收送日。
- 收件後第二個收送日：同上，取第二個。
- 當日打單：單據日期 = 打單當天，不找收送日。「固定收送日」欄可以空白；若有填，會被忽略（今天不是收送日也照用今天）。

各處的處理：

- 特處出貨單（special-shipdate.js）：特處列優先，其次同飯店的其他部門列；當日打單 → 出貨日 = 打單日，標籤「收送日設定・特處・當日打單」。
- 洗滌回報頁（sendwash-core.js）、盤點頁（index.html getTargetDateStr）、盤點共用函式（lib/inventory-open-date.js）：當日打單 = 當天，與歐遊／H2O／花季等同日飯店相同。
- 盤點開放日的「下一個日期」一律是上一個日期 +1，與規則無關，所以 Cloud Functions 不需要重新部署（行為不變）。
- Apps Script 的 baiqiReadDeliverySchedules 要先更新（見 docs/delivery-schedule-second-day.gs），否則「更新設定」會因為規則不支援而失敗。
