// 結帳日 09:30（台北）產生對帳單。只在伺服器跑，簽收頁不參與。
import { attemptWithBackoff, sheetPricesFromRows } from './price-catalog.js';
import {
    billingGroupForDate,
    dueHotelKeywords,
    hotelKeywordsFromTemplate,
    hotelPeriodQueries,
    settlementWarnings,
} from './billing-schedule.js';
import {
    aliasSourceKeywords,
    canonicalHotelKeyword,
    caseDocumentId,
    closingPeriod,
    commitOnce,
    createInvoiceEngine,
    customerOf,
    recordDate,
    rowsForPeriod,
} from './auto-close.js';
import { statementMonthKey } from './statement-case.js';
import { regroupBillingJobs } from './statement-groups.js';
import { sheetProfileFor } from './logistics-items.js';
import './flower-branch.js';

// 鼎王按部門出帳；然一將客衣獨立出帳，其餘部門仍歸然一。
const DEPARTMENT_STATEMENT_HOTELS = new Set(['鼎王', '然一', '驛館']);

function alreadyExists(error) {
    return error?.code === 6 || error?.code === 'already-exists' || error?.code === 'ALREADY_EXISTS';
}

async function writeMarker(db, id, fields) {
    try {
        await db.collection('statement_auto_runs').doc(id).create({
            ...fields,
            caseId: id,
            completedAt: new Date().toISOString(),
        });
        return 'written';
    } catch (error) {
        if (alreadyExists(error)) return 'already_completed';
        throw error;
    }
}

export function signatureCoverage(documents, customer, start, end) {
    let signed = 0;
    let unsigned = 0;
    const folded = globalThis.FlowerBranch.foldForBilling(documents);
    for (const { data } of folded) {
        const date = recordDate(data.date);
        if (data.manualDeletedReceipt || customerOf(data) !== customer || date < start || date > end) continue;
        const parent = String(data.hotelKeyword || '').trim();
        const dept = String(data.deptName || '').trim();
        const hotel = dept && dept !== parent ? `${parent} ${dept}` : parent;
        if (hotel.includes('回洗') || dept.includes('回洗')) continue;
        if (String(data.clientSig || '').trim() || String(data.driverSig || '').trim()) signed += 1;
        else unsigned += 1;
    }
    return { signedReceiptCount: signed, unsignedReceiptCount: unsigned };
}

async function readOneHotelPeriod(db, hotelKeyword, start, end) {
    const queries = hotelPeriodQueries(start, end).map(spec => {
        const base = db.collection('logistics_records').where('hotelKeyword', '==', hotelKeyword);
        if (spec.kind === 'prefix') return base.where('date', '>=', spec.prefix).where('date', '<=', `${spec.prefix}\uf8ff`);
        if (spec.kind === 'timestamp') {
            return base
                .where('date', '>=', new Date(`${spec.start}T00:00:00+08:00`))
                .where('date', '<=', new Date(`${spec.end}T23:59:59.999+08:00`));
        }
        return base.where('date', '>=', spec.start).where('date', '<=', spec.end);
    });
    const docs = new Map();
    for (const snap of await Promise.all(queries.map(query => query.get()))) {
        snap.forEach(doc => docs.set(doc.id, { id: doc.id, data: doc.data() }));
    }
    return [...docs.values()].filter(doc => {
        const date = recordDate(doc.data.date);
        return date >= start && date <= end;
    });
}

async function readHotelPeriod(db, hotelKeyword, start, end) {
    const canonical = canonicalHotelKeyword(hotelKeyword);
    const flowerKeywords = globalThis.FlowerBranch.logisticsLookupKeywords(canonical);
    const docs = new Map();
    for (const keyword of flowerKeywords || aliasSourceKeywords(canonical)) {
        for (const doc of await readOneHotelPeriod(db, keyword, start, end)) {
            const data = flowerKeywords ? doc.data : { ...doc.data, hotelKeyword: canonical };
            docs.set(doc.id, { id: doc.id, data });
        }
    }
    const list = [...docs.values()];
    return flowerKeywords ? globalThis.FlowerBranch.foldForBilling(list) : list;
}

async function findMonthCase(db, customer, endDate) {
    const month = statementMonthKey(endDate);
    if (!month) return null;
    const snap = await db.collection('statement_cases').where('customerKey', '==', customer).get();
    const matches = [];
    snap.forEach(doc => {
        const data = doc.data() || {};
        if (data.supersededBy) return;
        if (statementMonthKey(data.endDate) !== month) return;
        matches.push({ id: doc.id, ...data });
    });
    matches.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return matches[0] || null;
}

async function outcome(db, customer, period) {
    const id = await caseDocumentId(customer, period.startDate, period.endDate);
    const [marker, existing] = await Promise.all([
        db.collection('statement_auto_runs').doc(id).get(),
        db.collection('statement_cases').doc(id).get(),
    ]);
    if (marker.exists) return { id, action: 'done', status: marker.data()?.status || 'already_completed' };
    if (existing.exists) return { id, action: 'manual' };
    const monthCase = await findMonthCase(db, customer, period.endDate);
    if (monthCase) return { id: monthCase.id, action: 'manual' };
    return { id, action: 'create' };
}

async function configDoc(db, name) {
    const snap = await db.collection('inventory_config').doc(name).get();
    return snap.exists ? snap.data() : {};
}

async function loadMaster(masterUrl, fetchFn, backoffMs) {
    const url = new URL(masterUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'script.google.com') {
        throw new Error('FINANCE_MASTER_URL 必須是既有 Apps Script HTTPS 網址');
    }
    url.searchParams.set('action', 'getFinanceMasterData');
    return attemptWithBackoff(async () => {
        const response = await fetchFn(url, { signal: AbortSignal.timeout(20000) });
        if (!response.ok) throw new Error(`財務主資料 HTTP ${response.status}`);
        const body = await response.json();
        if (!body.success || !Array.isArray(body.prices) || !Array.isArray(body.clients)) throw new Error('財務主資料不完整');
        return body;
    }, { attempts: 3, delayMs: backoffMs });
}

async function pricingContext(db, masterUrl, fetchFn, backoffMs, template) {
    if (!template.items?.length) throw new Error('缺少品項排序 master_template');
    const [master, pricing, effective, custom] = await Promise.all([
        loadMaster(masterUrl, fetchFn, backoffMs),
        configDoc(db, 'finance_annual_pricing'),
        configDoc(db, 'finance_effective_prices'),
        configDoc(db, 'custom_prices'),
    ]);
    const base = {
        sheetPrices: sheetPricesFromRows(master.prices),
        customPrices: custom.prices || {},
        sheetClients: {},
        logisticsMasterItems: template.items,
        effectivePriceRules: effective.rules || [],
        pricingRules: {
            holidays: pricing.holidays || [],
            rebates: pricing.rebates || [],
            managementFees: pricing.managementFees || [],
        },
    };
    base.sheetClients = createInvoiceEngine({ ...base, rawLogisticsData: [] }).parseFinanceClientRows(master.clients);
    return base;
}

async function rememberManual(db, id, date) {
    return commitOnce({
        db,
        id,
        snapshot: null,
        eventId: `billing-day:${date}`,
        receiptId: '',
        eventTime: date,
    });
}

// 組合單只用合併後的案件編號出帳。各成員再記一筆完成標記，下次結帳日直接跳過，不再讀出貨、不再打試算表。
async function markMembersCombined(db, job, combinedId, date, group, logger) {
    for (const part of job.jobs) {
        if (!part.id || part.id === combinedId) continue;
        try {
            await writeMarker(db, part.id, {
                status: 'completed',
                customerKey: part.customer,
                startDate: job.period.startDate,
                endDate: job.period.endDate,
                billingGroup: group,
                combinedCaseId: combinedId,
                combinedCustomerKey: job.customer,
                eventId: `billing-day:${date}`,
            });
        } catch (error) {
            logger?.warn?.('combined_member_marker_failed', {
                customer: part.customer,
                error: error?.message || String(error),
            });
        }
    }
}

async function publishCustomer(db, { id, customer, customers, period, documents, context, date, group, logger }) {
    const names = customers?.length ? customers : [customer];
    const rows = names.flatMap(name => rowsForPeriod(documents, name, period.startDate, period.endDate));
    const coverage = names.reduce((sum, name) => {
        const part = signatureCoverage(documents, name, period.startDate, period.endDate);
        return {
            signedReceiptCount: sum.signedReceiptCount + part.signedReceiptCount,
            unsignedReceiptCount: sum.unsignedReceiptCount + part.unsignedReceiptCount,
        };
    }, { signedReceiptCount: 0, unsignedReceiptCount: 0 });
    if (!rows.length) {
        await writeMarker(db, id, {
            status: 'skipped_empty',
            customerKey: customer,
            startDate: period.startDate,
            endDate: period.endDate,
            billingGroup: group,
            ...coverage,
        });
        return { customer, id, status: 'skipped_empty', ...coverage };
    }
    const qtyWarnings = globalThis.FlowerBranch.quantityWarnings || [];
    if (qtyWarnings.length) logger?.warn?.('flower_quantity_mismatch', { customer, warnings: qtyWarnings });
    const snapshot = createInvoiceEngine({ ...context, rawLogisticsData: rows }).build(customer, period.startDate, period.endDate);
    const status = await commitOnce({
        db,
        id,
        snapshot,
        eventId: `billing-day:${date}`,
        receiptId: '',
        eventTime: date,
        meta: { billingGroup: group, ...coverage },
    });
    return { customer, id, status, ...coverage, startDate: period.startDate, endDate: period.endDate };
}

export async function runBillingDay({
    db,
    date,
    masterUrl,
    fetchFn = globalThis.fetch,
    logger = console,
    backoffMs = 1000,
}) {
    const group = billingGroupForDate(date);
    if (!group) return { status: 'not_billing_day', billingGroup: null, results: [], warnings: [], failures: [] };

    const [groupsDoc, template] = await Promise.all([
        configDoc(db, 'finance_settlement_groups'),
        configDoc(db, 'master_template'),
    ]);
    const groups = groupsDoc.groups || {};
    const baseNames = hotelKeywordsFromTemplate(template);
    const warnings = settlementWarnings(baseNames, groups);
    for (const warning of warnings) {
        const entry = { ...warning, date, billingGroup: group };
        if (warning.type === 'unknown_day' || warning.type === 'not_in_template') logger.warn?.('billing_day_warning', entry);
        else logger.info?.('billing_day_notice', entry);
    }
    if (!template.items?.length) throw new Error('缺少品項排序 master_template');

    const hotels = dueHotelKeywords(baseNames, groups, group);
    const results = [];
    const pending = [];
    for (const hotel of hotels) {
        const period = closingPeriod(hotel, date, groups);
        if (!period) continue;
        if (DEPARTMENT_STATEMENT_HOTELS.has(hotel)) {
            const documents = await readHotelPeriod(db, hotel, period.startDate, period.endDate);
            const customers = [...new Set(documents.map(doc => customerOf(doc.data)).filter(Boolean))];
            if (!customers.length) {
                const id = await caseDocumentId(hotel, period.startDate, period.endDate);
                await writeMarker(db, id, {
                    status: 'skipped_empty',
                    customerKey: hotel,
                    startDate: period.startDate,
                    endDate: period.endDate,
                    billingGroup: group,
                    signedReceiptCount: 0,
                    unsignedReceiptCount: 0,
                });
                results.push({ customer: hotel, id, status: 'skipped_empty' });
                continue;
            }
            for (const customer of customers) {
                // 部門帳單沿用母飯店這次的結帳區間。部門名稱本身對不到 1 號組時，不能改去查別的結帳日。
                const customerPeriod = period;
                if (!customerPeriod) continue;
                const prior = await outcome(db, customer, customerPeriod);
                if (prior.action === 'done') {
                    results.push({ customer, id: prior.id, status: 'already_completed' });
                    continue;
                }
                if (prior.action === 'manual') {
                    results.push({ customer, id: prior.id, status: await rememberManual(db, prior.id, date) });
                    continue;
                }
                pending.push({ hotel, customer, id: prior.id, period: customerPeriod, documents });
            }
            continue;
        }
        const prior = await outcome(db, hotel, period);
        if (prior.action === 'done') {
            results.push({ customer: hotel, id: prior.id, status: 'already_completed' });
            continue;
        }
        if (prior.action === 'manual') {
            results.push({ customer: hotel, id: prior.id, status: await rememberManual(db, prior.id, date) });
            continue;
        }
        pending.push({ hotel, customer: hotel, id: prior.id, period, documents: null });
    }

    if (pending.length) {
        const context = await pricingContext(db, masterUrl, fetchFn, backoffMs, template);
        const jobs = regroupBillingJobs(pending, name => sheetProfileFor(context.sheetClients, name));
        const documentsByHotel = new Map();
        for (const job of jobs) {
            for (const part of job.jobs) if (part.documents) documentsByHotel.set(part.hotel, part.documents);
        }
        for (const job of jobs) {
            try {
                let caseId = job.jobs[0].id;
                if (job.members.length > 1) {
                    const prior = await outcome(db, job.customer, job.period);
                    caseId = prior.id;
                    if (prior.action !== 'create') {
                        await markMembersCombined(db, job, prior.id, date, group, logger);
                        results.push({
                            customer: job.customer,
                            id: prior.id,
                            status: prior.action === 'manual' ? 'skipped_existing' : (prior.status || 'already_completed'),
                        });
                        continue;
                    }
                }
                const documents = [];
                for (const part of job.jobs) {
                    if (!documentsByHotel.has(part.hotel)) {
                        documentsByHotel.set(part.hotel, await readHotelPeriod(db, part.hotel, job.period.startDate, job.period.endDate));
                    }
                    documents.push(...documentsByHotel.get(part.hotel));
                }
                const published = await publishCustomer(db, {
                    id: caseId,
                    customer: job.customer,
                    customers: job.members,
                    period: job.period,
                    documents,
                    context,
                    date,
                    group,
                    logger,
                });
                results.push(published);
                if (job.members.length > 1 && published.status !== 'failed') {
                    await markMembersCombined(db, job, published.id, date, group, logger);
                }
            } catch (error) {
                results.push({ customer: job.customer, id: job.jobs[0].id, status: 'failed', error: error?.message || String(error) });
            }
        }
    }

    const failures = results.filter(result => result.status === 'failed');
    logger.info?.('billing_day_done', {
        date,
        billingGroup: group,
        hotels: hotels.length,
        created: results.filter(result => result.status === 'created').length,
        failures: failures.length,
    });
    return { status: 'done', billingGroup: group, results, warnings, failures };
}

export async function handleBillingSchedule({
    date,
    enabled,
    db,
    masterUrl,
    fetchFn,
    logger = console,
    backoffMs = 1000,
}) {
    const billingGroup = billingGroupForDate(date);
    if (!enabled || !billingGroup) {
        logger.info?.('auto_statement_schedule_noop', { date, enabled: !!enabled, billingGroup, firestoreReads: 0 });
        return { status: 'noop', billingGroup, results: [], warnings: [], failures: [] };
    }
    return runBillingDay({ db, date, masterUrl, fetchFn, logger, backoffMs });
}
