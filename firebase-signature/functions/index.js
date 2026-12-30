import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { defineString, defineBoolean, defineSecret } from 'firebase-functions/params';
import * as logger from 'firebase-functions/logger';
import { taipeiDate } from './lib/auto-close.js';
import { BILLING_CRON, BILLING_TIME_ZONE } from './lib/billing-schedule.js';
import { handleBillingSchedule } from './lib/billing-run.js';
import { PROD_HOST } from './lib/einvoice-client.js';
import { clientNotifyEmail, deliveryChoiceFromClients, statementNotifyEmails } from './lib/einvoice-amount.js';
import { issueStatement, testConnection, voidStatement } from './lib/einvoice-issue.js';
import { deliverStatementEmail, resolveSendMethod } from './lib/statement-delivery.js';
import { statementXlsxBuffer } from './lib/statement-xlsx.js';
import nodemailer from 'nodemailer';
import { catchUpExpiredOpenDate, handleReceiptWrite, markNoPickup, runAutoClose } from './lib/inventory-open-date-service.js';

if (BILLING_CRON !== '30 9 1,25,28,29,30,31 * *' || BILLING_TIME_ZONE !== 'Asia/Taipei') {
    throw new Error('結帳排程常數與部署字串不一致');
}

initializeApp();
const db = getFirestore();
const enabled = defineBoolean('AUTO_STATEMENTS_ENABLED', { default: false });
const masterUrl = defineString('FINANCE_MASTER_URL');
// FUNCTION_REGION 是 Firebase 保留名稱，不能寫進 .env，非互動部署會失敗。
const region = defineString('SIGNATURE_FUNCTION_REGION', { default: 'asia-east1' });
const uecUserId = defineSecret('UEC_USER_ID');
const uecAuth = defineSecret('UEC_AUTH');
const uecApiKey = defineSecret('UEC_API_KEY');
const uecCompanyId = defineSecret('UEC_COMPANY_ID');
const uecEnv = defineSecret('UEC_ENV');
const einvoiceStaffEmails = defineSecret('EINVOICE_STAFF_EMAILS');
const einvoiceSecrets = [uecUserId, uecAuth, uecApiKey, uecCompanyId, uecEnv, einvoiceStaffEmails];
const smtpUser = defineSecret('STATEMENT_SMTP_USER');
const smtpPass = defineSecret('STATEMENT_SMTP_PASS');
const smtpHost = defineString('STATEMENT_SMTP_HOST', { default: 'smtp.gmail.com' });
const smtpPort = defineString('STATEMENT_SMTP_PORT', { default: '465' });

// 簽收當下不產單。Cloud Scheduler 只在結帳日 09:30（台北）啟動；
// 不是結帳日、或開關沒開時，函式直接結束，不讀 Firestore。
export const autoStatementOnBillingDay = onSchedule({
    schedule: '30 9 1,25,28,29,30,31 * *',
    timeZone: 'Asia/Taipei',
    region,
    timeoutSeconds: 540,
    memory: '512MiB',
    maxInstances: 1,
    retryCount: 2,
}, async event => {
    const date = taipeiDate(event.scheduleTime || new Date());
    const result = await handleBillingSchedule({
        date,
        enabled: enabled.value(),
        db,
        masterUrl: masterUrl.value(),
        logger,
    });
    if (result.failures?.length) {
        logger.error('auto_statement_partial_failure', { date, failures: result.failures });
        throw new Error(`有 ${result.failures.length} 家結帳單未完成，將重試已完成以外的客戶`);
    }
});

// 盤點開放日期：物流單簽名出現（或撤銷）時，雲端決定下一張盤點單據日期。
// 沒有簽名變化的寫入直接結束，不讀 Firestore。
export const inventoryOpenDateOnReceipt = onDocumentWritten({
    document: 'logistics_records/{receiptId}',
    region,
    maxInstances: 5,
    retry: false,
}, async event => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    const result = await handleReceiptWrite({ db, id: event.params.receiptId, before, after });
    if (result.changed || result.review) logger.info('inventory_open_date', { receipt: event.params.receiptId, ...result });
});

// 每天 12:05（台北）：過期的開放日改開今天或之後的收送日。沒有到期批次時只讀 1 份摘要。
export const inventoryOpenDateAutoClose = onSchedule({
    schedule: '5 12 * * *',
    timeZone: 'Asia/Taipei',
    region,
    maxInstances: 1,
    retryCount: 2,
}, async () => {
    const result = await runAutoClose({ db, logger });
    logger.info('inventory_auto_close', {
        closed: result.closed.length,
        expiredAdvanced: result.expiredAdvanced?.length || 0,
        emptyAdvanced: result.emptyAdvanced?.length || 0,
        skipped: result.skipped?.length || 0,
        failures: result.failures?.length || 0,
    });
    if (result.failures?.length) throw new Error(`有 ${result.failures.length} 個批次自動結單失敗`);
});

// 現場頁只有在看到過期日期時才呼叫一次，不另排程。沒過期就不寫。
export const inventoryOpenDateCatchUp = onCall({
    region,
    invoker: 'public',
    timeoutSeconds: 30,
    memory: '256MiB',
    maxInstances: 5,
}, async request => {
    const batchId = String(request.data?.batchId || '').trim();
    if (!batchId) throw new HttpsError('invalid-argument', '缺少批次');
    try {
        return await catchUpExpiredOpenDate({ db, batchId, logger });
    } catch (error) {
        logger.error('inventory_open_date_catchup_failed', { batchId, error: error.message });
        throw new HttpsError('failed-precondition', '開放日期沒有改成下一個收送日');
    }
});

// 現場按「本日無收回」：不需簽名，開放日期直接改成下一個收送日。有數量的日子會被拒絕。
export const inventoryOpenDateNoPickup = onCall({
    region,
    invoker: 'public',
    timeoutSeconds: 30,
    memory: '256MiB',
    maxInstances: 5,
}, async request => {
    const batchId = String(request.data?.batchId || '').trim();
    const date = String(request.data?.date || '').trim();
    if (!batchId || !date) throw new HttpsError('invalid-argument', '缺少批次或日期');
    try {
        return await markNoPickup({ db, batchId, date, logger });
    } catch (error) {
        if (error.userFacing) throw new HttpsError('failed-precondition', error.message);
        logger.error('inventory_no_pickup_failed', { batchId, date, error: error.message });
        throw new HttpsError('internal', '無法標示無收回，請稍後再試');
    }
});

function staffEmail(request, purpose = 'invoice') {
    if (!request.auth) {
        throw new HttpsError('unauthenticated', purpose === 'mail'
            ? '請先用員工 Google 帳號登入後再寄出對帳單。'
            : '請先用員工 Google 帳號登入後再操作電子發票。');
    }
    const email = String(request.auth.token?.email || '').trim().toLowerCase();
    const allow = String(einvoiceStaffEmails.value() || '')
        .split(',')
        .map(item => item.trim().toLowerCase())
        .filter(Boolean);
    if (!allow.length) {
        throw new HttpsError('failed-precondition', purpose === 'mail'
            ? '尚未設定可寄信的員工信箱。'
            : '尚未設定可開票的員工信箱。');
    }
    if (!email || !allow.includes(email)) {
        throw new HttpsError('permission-denied', purpose === 'mail'
            ? '這個帳號不能寄出對帳單。'
            : '這個帳號不能開立或作廢發票。');
    }
    return email;
}

function einvoiceConfig() {
    const creds = {
        companyID: String(uecCompanyId.value() || '').trim() || '96842769',
        userID: String(uecUserId.value() || '').trim(),
        authPlain: String(uecAuth.value() || '').trim(),
        apiKey: String(uecApiKey.value() || '').trim(),
    };
    if (!creds.userID || !creds.authPlain || !creds.apiKey) {
        throw new HttpsError('failed-precondition', '電子發票帳號未設定完整。');
    }
    if (!/^\d{8}$/.test(creds.companyID)) {
        throw new HttpsError('failed-precondition', '賣方統編需為 8 碼。');
    }
    // 汎宇網站在正式機。測試機沒有這個賣方／買方統編，會回「查無此統編」。
    // 開立、作廢、連線測試都打正式機，不再跟 UEC_ENV 走測試機。
    return { creds, host: PROD_HOST };
}

// 開立與作廢都不自動重送。逾時改由 /queryInvoice 確認，避免同一張 orderID 送兩次。
async function postEinvoice(url, body) {
    let response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(20000),
        });
    } catch (error) {
        error.uncertain = true;
        throw error;
    }
    const text = await response.text();
    let json = null;
    if (text) {
        try {
            json = JSON.parse(text);
        } catch {
            const error = new Error(response.ok ? '電子發票服務回應不是 JSON。' : `電子發票服務回應 HTTP ${response.status}`);
            error.httpStatus = response.status;
            if (!response.ok && response.status >= 500) error.uncertain = true;
            if (response.ok) error.uncertain = true;
            throw error;
        }
    }
    if (!response.ok) {
        const error = new Error(String(json?.statusDesc || '').trim() || `電子發票服務回應 HTTP ${response.status}`);
        error.httpStatus = response.status;
        if (response.status >= 500) error.uncertain = true;
        throw error;
    }
    return json || {};
}

async function financeClientRows() {
    const base = String(masterUrl.value() || '').trim();
    if (!base) throw new Error('客戶資料表沒有讀到，這張沒有開立。');
    let url;
    try {
        url = new URL(base);
    } catch {
        throw new Error('客戶資料表網址不正確，這張沒有開立。');
    }
    if (url.protocol !== 'https:' || url.hostname !== 'script.google.com') {
        throw new Error('客戶資料表網址不正確，這張沒有開立。');
    }
    url.searchParams.set('action', 'getFinanceMasterData');
    let response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    } catch {
        throw new Error('客戶資料表沒有讀到，這張沒有開立。');
    }
    if (!response.ok) throw new Error('客戶資料表沒有讀到，這張沒有開立。');
    let body;
    try {
        body = await response.json();
    } catch {
        throw new Error('客戶資料表沒有讀到，這張沒有開立。');
    }
    if (!Array.isArray(body?.clients)) throw new Error('客戶資料表沒有讀到，這張沒有開立。');
    return body.clients;
}

function callableError(error) {
    if (error instanceof HttpsError) return error;
    const message = error?.message || '電子發票沒有完成。';
    logger.error('einvoice_failed', { message });
    return new HttpsError('failed-precondition', message);
}

const einvoiceOptions = {
    region,
    secrets: einvoiceSecrets,
    invoker: 'public',
    timeoutSeconds: 60,
    memory: '256MiB',
};

// 只有送件中心按確認後才會進來。結帳日排程不呼叫這兩個函式。
export const issueStatementInvoice = onCall(einvoiceOptions, async request => {
    try {
        const actor = staffEmail(request);
        const caseId = String(request.data?.caseId || '').trim();
        const version = Number(request.data?.version);
        if (!caseId || !Number.isInteger(version)) throw new HttpsError('invalid-argument', '缺少帳單或版本。');
        const config = einvoiceConfig();
        const snap = await db.collection('statement_cases').doc(caseId).get();
        const clients = await financeClientRows();
        const caseData = snap.exists ? snap.data() || {} : {};
        const latestVersion = (Array.isArray(caseData.versions) ? caseData.versions : []).find(row => Number(row?.version) === Number(caseData.latestVersion));
        const buyerEmail = clientNotifyEmail(clients, caseData.customerKey || latestVersion?.snapshot?.customerKey || '', {
            taxId: latestVersion?.snapshot?.profile?.taxId,
            title: latestVersion?.snapshot?.profile?.name,
        });
        return await issueStatement({
            db,
            send: (path, body) => postEinvoice(`${config.host}${path}`, body),
            creds: config.creds,
            caseId,
            version,
            clients,
            actor,
            buyerEmail,
            host: config.host,
        });
    } catch (error) {
        throw callableError(error);
    }
});

export const voidStatementInvoice = onCall(einvoiceOptions, async request => {
    try {
        const actor = staffEmail(request);
        const caseId = String(request.data?.caseId || '').trim();
        const version = Number(request.data?.version);
        if (!caseId || !Number.isInteger(version)) throw new HttpsError('invalid-argument', '缺少帳單或版本。');
        const config = einvoiceConfig();
        return await voidStatement({
            db,
            send: (path, body) => postEinvoice(`${config.host}${path}`, body),
            creds: config.creds,
            caseId,
            version,
            reason: request.data?.reason,
            actor,
        });
    } catch (error) {
        throw callableError(error);
    }
});

// 只有送件中心按「寄出」才會進來。結帳與產生對帳單都不寄信。
export const sendStatementEmail = onCall({
    region,
    secrets: [smtpUser, smtpPass, einvoiceStaffEmails],
    invoker: 'public',
    timeoutSeconds: 60,
    memory: '512MiB',
}, async request => {
    try {
        const actor = staffEmail(request, 'mail');
        const caseId = String(request.data?.caseId || '').trim();
        const version = Number(request.data?.version);
        if (!caseId || !Number.isInteger(version)) throw new HttpsError('invalid-argument', '缺少帳單或版本。');
        const snap = await db.collection('statement_cases').doc(caseId).get();
        if (!snap.exists) throw new HttpsError('not-found', '找不到這張帳單。');
        const data = snap.data() || {};
        if (Number(data.latestVersion) !== version) throw new HttpsError('failed-precondition', '這不是最新版，請重新整理後再寄。');
        const versionRow = (Array.isArray(data.versions) ? data.versions : []).find(row => Number(row?.version) === version);
        if (!versionRow?.snapshot) throw new HttpsError('not-found', '找不到這一版帳單的明細，無法產生 Excel 對帳單檔案。');
        const customerKey = data.customerKey || versionRow.snapshot.customerKey || '';
        const clients = await financeClientRows();
        const lookup = {
            taxId: versionRow.snapshot?.profile?.taxId,
            title: versionRow.snapshot?.profile?.name,
        };
        const choice = deliveryChoiceFromClients(clients, customerKey, lookup);
        const method = resolveSendMethod(choice, Boolean(String(data.lineRecipient || '').trim()));
        if (method === 'invalid') throw new HttpsError('failed-precondition', '客戶資料表的傳送方式無法辨識。請改成 LINE 或 email。這封沒有寄出。');
        if (method !== 'email') throw new HttpsError('failed-precondition', '這家的傳送方式是 LINE，沒有寄信。');
        const recipients = statementNotifyEmails(clients, customerKey, lookup);
        if (!recipients.length) throw new HttpsError('failed-precondition', '客戶資料表沒有對帳單信箱，也沒有電子信箱，不能寄出。');
        const user = String(smtpUser.value() || '').trim();
        const pass = String(smtpPass.value() || '').trim();
        if (!user || !pass) throw new HttpsError('failed-precondition', '尚未設定寄信帳號。請設定 STATEMENT_SMTP_USER 與 STATEMENT_SMTP_PASS。');
        let itemTemplate = [];
        try {
            const templateSnap = await db.collection('inventory_config').doc('master_template').get();
            itemTemplate = templateSnap.exists ? (templateSnap.data()?.items || []) : [];
        } catch (error) {
            logger.warn('statement_email_template_fallback', { caseId, error: error?.message || String(error) });
        }
        const xlsxBytes = statementXlsxBuffer(versionRow.snapshot, itemTemplate);
        const port = Number(smtpPort.value() || 465);
        const transport = nodemailer.createTransport({
            host: String(smtpHost.value() || 'smtp.gmail.com').trim(),
            port,
            secure: port === 465,
            auth: { user, pass },
        });
        const sent = await deliverStatementEmail({
            transport,
            from: user,
            snapshot: versionRow.snapshot,
            recipients,
            xlsxBytes,
        });
        logger.info('statement_email_sent', { caseId, version, count: sent.recipients.length, actor });
        return { ok: true, filename: sent.filename, subject: sent.subject, recipients: sent.recipients };
    } catch (error) {
        throw callableError(error);
    }
});

export const testEInvoiceConnection = onCall(einvoiceOptions, async request => {
    try {
        staffEmail(request);
        const config = einvoiceConfig();
        return await testConnection({
            send: (path, body) => postEinvoice(`${config.host}${path}`, body),
            creds: config.creds,
        });
    } catch (error) {
        throw callableError(error);
    }
});
