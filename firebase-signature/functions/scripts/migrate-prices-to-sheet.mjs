#!/usr/bin/env node
// Dry-run by default. Reads 價格總表 and Firebase price catalogs, writes a diff report.
// --apply writes the sheet only. This repository task must never run --apply.
//
// Sheet read: same Apps Script GET as finance.html / Cloud Functions
//   GET FINANCE_MASTER_URL?action=getFinanceMasterData
// Sheet write (companybrain quotation sync uses the same Sheets API):
//   POST https://sheets.googleapis.com/v4/spreadsheets/{id}/values/'價格總表'!A1:append
//   Blank price cells: PUT values on column D of that existing row only.
// Firestore read: REST GET inventory_config/custom_prices and finance_effective_prices
// Auth: GOOGLE_SA_JSON (raw JSON or a file path). Optional GOOGLE_SA_JSON_B64.
//
//   node firebase-signature/functions/scripts/migrate-prices-to-sheet.mjs
//   node firebase-signature/functions/scripts/migrate-prices-to-sheet.mjs --out /tmp/price-migrate
//   node ... --sheet-json prices.json --custom-json custom.json --effective-json effective.json
//   node ... --apply     # writes the sheet; do not run unless the owner asked

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createPrivateKey, createSign } from 'node:crypto';
import { resolve } from 'node:path';
import {
    FINANCE_MASTER_URL, FIRESTORE_PROJECT, PRICE_SHEET_ID, PRICE_SHEET_TAB,
    migrationCsv, migrationSummaryZh, planPriceMigration,
} from '../lib/price-migration.js';

const args = process.argv.slice(2);
const flag = name => args.includes(name);
const option = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : '';
};

if (flag('--help') || flag('-h')) {
    console.log(`價格總表遷移（預設只預覽）
  --out DIR              報告目錄，預設 ./price-migrate-report
  --sheet-json FILE      使用已下載的 prices 二維陣列，不讀試算表
  --custom-json FILE     custom_prices.prices 物件
  --effective-json FILE  finance_effective_prices.rules 陣列
  --apply                寫入試算表。預設關閉。本次任務禁止執行。
`);
    process.exit(0);
}

const apply = flag('--apply');
const outDir = resolve(option('--out') || 'price-migrate-report');

function b64url(value) {
    return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
}

async function loadServiceAccount() {
    const b64 = String(process.env.GOOGLE_SA_JSON_B64 || '').trim();
    let raw = b64 ? Buffer.from(b64, 'base64').toString('utf8') : String(process.env.GOOGLE_SA_JSON || '').trim();
    if (!raw) return null;
    if (!raw.startsWith('{') && existsSync(raw)) raw = await readFile(raw, 'utf8');
    const json = JSON.parse(raw);
    if (!json.client_email || !json.private_key) throw new Error('GOOGLE_SA_JSON 缺少 client_email 或 private_key');
    return json;
}

async function accessToken(sa, scope) {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url({ alg: 'RS256', typ: 'JWT' });
    const body = b64url({
        iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    });
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${body}`);
    const jwt = `${header}.${body}.${signer.sign(createPrivateKey(sa.private_key)).toString('base64url')}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
    });
    if (!res.ok) throw new Error(`Google 授權失敗（${res.status}）`);
    return (await res.json()).access_token;
}

function decodeValue(value) {
    if (!value || typeof value !== 'object') return null;
    if ('stringValue' in value) return value.stringValue;
    if ('integerValue' in value) return Number(value.integerValue);
    if ('doubleValue' in value) return Number(value.doubleValue);
    if ('booleanValue' in value) return value.booleanValue;
    if ('nullValue' in value) return null;
    if ('timestampValue' in value) return value.timestampValue;
    if ('mapValue' in value) return decodeFields(value.mapValue.fields || {});
    if ('arrayValue' in value) return (value.arrayValue.values || []).map(decodeValue);
    return null;
}

function decodeFields(fields) {
    const out = {};
    for (const [key, value] of Object.entries(fields || {})) out[key] = decodeValue(value);
    return out;
}

async function readJsonFile(path) {
    return JSON.parse(await readFile(path, 'utf8'));
}

async function readSheetRows() {
    const file = option('--sheet-json');
    if (file) {
        const data = await readJsonFile(file);
        return Array.isArray(data) ? data : data.prices;
    }
    const url = `${FINANCE_MASTER_URL}?action=getFinanceMasterData`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`讀取價格總表失敗 HTTP ${res.status}`);
    const body = await res.json();
    if (!body.success || !Array.isArray(body.prices)) throw new Error(body.error || '價格總表格式不完整');
    return body.prices;
}

async function readFirestoreDoc(sa, path) {
    const token = await accessToken(sa, 'https://www.googleapis.com/auth/datastore');
    const url = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT}/databases/(default)/documents/${path}`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    if (res.status === 404) return {};
    if (!res.ok) throw new Error(`讀取 Firestore ${path} 失敗（${res.status}）`);
    const doc = await res.json();
    return decodeFields(doc.fields || {});
}

async function readCustomPrices(sa) {
    const file = option('--custom-json');
    if (file) {
        const data = await readJsonFile(file);
        return data.prices && typeof data.prices === 'object' ? data.prices : data;
    }
    if (!sa) throw new Error('讀取 custom_prices 需要 GOOGLE_SA_JSON，或改用 --custom-json');
    const doc = await readFirestoreDoc(sa, 'inventory_config/custom_prices');
    return doc.prices && typeof doc.prices === 'object' ? doc.prices : {};
}

async function readEffectiveRules(sa) {
    const file = option('--effective-json');
    if (file) {
        const data = await readJsonFile(file);
        return Array.isArray(data) ? data : (data.rules || []);
    }
    if (!sa) throw new Error('讀取 finance_effective_prices 需要 GOOGLE_SA_JSON，或改用 --effective-json');
    const doc = await readFirestoreDoc(sa, 'inventory_config/finance_effective_prices');
    return Array.isArray(doc.rules) ? doc.rules : [];
}

async function readPriceCell(sa, rowNumber) {
    const token = await accessToken(sa, 'https://www.googleapis.com/auth/spreadsheets');
    const range = `'${PRICE_SHEET_TAB}'!D${rowNumber}`;
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(PRICE_SHEET_ID)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`重讀第 ${rowNumber} 列價錢失敗（${res.status}）`);
    const body = await res.json();
    return body.values?.[0]?.[0] ?? '';
}

async function fillBlankCell(sa, rowNumber, price) {
    const current = await readPriceCell(sa, rowNumber);
    if (String(current ?? '').trim() !== '') {
        throw new Error(`第 ${rowNumber} 列價錢已不是空白，停止寫入以免覆寫`);
    }
    const token = await accessToken(sa, 'https://www.googleapis.com/auth/spreadsheets');
    const range = `'${PRICE_SHEET_TAB}'!D${rowNumber}`;
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(PRICE_SHEET_ID)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`;
    const res = await fetch(url, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values: [[price]] }),
    });
    if (!res.ok) throw new Error(`填寫第 ${rowNumber} 列空白價錢失敗（${res.status}）`);
}

async function appendRows(sa, rows) {
    if (!rows.length) return;
    const token = await accessToken(sa, 'https://www.googleapis.com/auth/spreadsheets');
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(PRICE_SHEET_ID)}/values/${encodeURIComponent(`'${PRICE_SHEET_TAB}'!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
    const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ majorDimension: 'ROWS', values: rows }),
    });
    if (!res.ok) throw new Error(`附加價格總表失敗（${res.status}）`);
}

const sa = await loadServiceAccount().catch(error => {
    if (option('--custom-json') && option('--effective-json')) return null;
    throw error;
});

const sheetRows = await readSheetRows();
const customPrices = await readCustomPrices(sa);
const effectiveRules = await readEffectiveRules(sa);
const plan = planPriceMigration({ sheetRows, customPrices, effectiveRules });
const summary = migrationSummaryZh(plan, { apply });

await mkdir(outDir, { recursive: true });
await writeFile(resolve(outDir, 'report.json'), JSON.stringify(plan, null, 2));
await writeFile(resolve(outDir, 'report.csv'), migrationCsv(plan));
await writeFile(resolve(outDir, 'summary.txt'), `${summary}\n`);
console.log(summary);
console.log(`\n報告已寫入 ${outDir}`);

if (!apply) {
    console.log('\n只預覽，沒有寫入。確認報告後才可加 --apply。');
    process.exit(0);
}

if (!sa) throw new Error('--apply 需要 GOOGLE_SA_JSON，且服務帳戶必須是試算表編輯者');
for (const fill of plan.writePlan.fills) {
    await fillBlankCell(sa, fill.sheetRow, fill.price);
}
await appendRows(sa, plan.writePlan.appends);
console.log(`已填空白 ${plan.writePlan.fills.length} 格，附加 ${plan.writePlan.appends.length} 列。沒有刪除或改寫既有非空白價錢。`);
