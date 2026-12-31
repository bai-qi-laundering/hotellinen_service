import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planPriceMigration, migrationSummaryZh } from '../firebase-signature/functions/lib/price-migration.js';
import { customerNameVariants, itemNameVariants } from '../firebase-signature/functions/lib/price-aliases.js';

test('customer aliases include the known sheet spellings and leave 禾鮮 unmatched', () => {
    assert.deepEqual(customerNameVariants('高廬 房務'), ['高廬 房務', '高盧 房務']);
    assert.ok(customerNameVariants('禾鮨').includes('禾鰭'));
    assert.equal(customerNameVariants('禾鮮').includes('禾鮨'), false);
    assert.ok(customerNameVariants('鴨點棧明誠').includes('鴨點棧裕誠'));
    assert.deepEqual(itemNameVariants('足巾'), ['足巾', '足布']);
    assert.deepEqual(itemNameVariants('特處中毛'), ['特處中毛']);
});

test('migration fills blank sheet cells, appends missing rows, and lists conflicts', () => {
    const plan = planPriceMigration({
        sheetRows: [
            ['飯店名稱', '部門分類', '品項名稱', '單價', '生效日'],
            ['頭等艙', '房務', '床單', '', ''],
            ['H2O', '房務', '足巾', 24.2, ''],
            ['高盧', '房務', '枕套', 5, ''],
        ],
        customPrices: {
            '頭等艙 房務_床單': 11.5,
            'H2O 房務_足巾': 3.8,
            '巨蛋 一般 一般處理_床墊': 27.6,
            '高廬 房務_枕套': 5,
        },
        effectiveRules: [
            { key: '頭等艙 房務_浴巾', start: '2026-10-01', price: 9 },
            { key: 'H2O 房務_足巾', start: '2026-08-26', price: 24.2 },
        ],
    });
    assert.equal(plan.counts.fillBlank, 1);
    assert.equal(plan.counts.conflict, 1);
    assert.equal(plan.counts.appendUndated, 1);
    assert.equal(plan.counts.appendDated, 2);
    assert.equal(plan.counts.same, 1);
    const fill = plan.actions.find(row => row.kind === 'fill-blank');
    assert.equal(fill.sheetRow, 2);
    assert.equal(fill.price, 11.5);
    const conflict = plan.actions.find(row => row.kind === 'conflict');
    assert.equal(conflict.price, 3.8);
    assert.equal(conflict.sheetPrice, 24.2);
    const summary = migrationSummaryZh(plan);
    assert.match(summary, /預覽模式/);
    assert.match(summary, /衝突/);
    assert.equal(summary.includes('寫入模式'), false);
});

test('finance preview reloads dated Firebase prices before planning', () => {
    const html = readFileSync(new URL('../finance.html', import.meta.url), 'utf8');
    const preview = html.slice(html.indexOf('async function previewPriceMigration'), html.indexOf('async function downloadPriceMigrationReport'));
    assert.match(preview, /ensureEffectivePrices\(true\)/);
    assert.match(preview, /effectiveRules: effectivePriceRules/);
    assert.match(html, /舊價目/);
});
