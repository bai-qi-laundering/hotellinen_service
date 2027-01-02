import test from 'node:test';
import assert from 'node:assert/strict';
import {
    WASH_ITEMS, collectWashItems, isRestaurantDepartment, isWashHiddenDepartment, washHotelList, washItemAlreadyListed,
} from './wash-config.js';

test('wash item list stays in the requested order', () => {
    assert.deepEqual(WASH_ITEMS, [
        '羽毛被', '枕頭', '床墊', '棉被', '毛毯', '坐墊', '抱枕套', '涼被',
        '嬰兒被', '嬰兒床裙', '嬰兒床包', '嬰兒頭圍', '嬰兒床圍', '嬰兒枕套',
        '門簾', '浴簾', '口布', '窗簾', '沙發套', '床尾巾', '床裙', '桌裙',
    ]);
    assert.equal(WASH_ITEMS.length, 22);
    assert.equal(WASH_ITEMS.at(-1), '桌裙');
});

test('restaurant departments reuse the existing dining names', () => {
    assert.equal(isRestaurantDepartment('日航', '餐廳'), true);
    assert.equal(isRestaurantDepartment('H2O', '西餐'), true);
    assert.equal(isRestaurantDepartment('H2O', '中餐'), true);
    assert.equal(isRestaurantDepartment('驛館', '法餐'), true);
    assert.equal(isRestaurantDepartment('驛館', '酒吧'), true);
    assert.equal(isRestaurantDepartment('承億', '餐廳(全日餐廳)'), true);
    assert.equal(isRestaurantDepartment('承億', '賀鴨郎(B1中餐廳)'), true);
    assert.equal(isRestaurantDepartment('承億', 'BARKAO'), true);
    assert.equal(isRestaurantDepartment('鼎王', '七賢'), true);
    assert.equal(isRestaurantDepartment('洲際', '餐飲部'), true);
    assert.equal(isRestaurantDepartment('驛館', '房務'), false);
    assert.equal(isRestaurantDepartment('花季', '裸湯'), false);
    assert.equal(isRestaurantDepartment('麥當勞', '房務'), false);
});

test('home list keeps every hotel and department, including restaurants', () => {
    const { hotels, excluded } = washHotelList([
        { baseName: '驛館', deptName: '房務' },
        { baseName: '驛館', deptName: '法餐' },
        { baseName: '驛館', deptName: '酒吧' },
        { baseName: '夏登', deptName: '餐廳' },
        { baseName: 'H2O', deptName: '房務' },
        { baseName: 'H2O', deptName: '西餐' },
        { baseName: '鼎王', deptName: '七賢' },
        { baseName: '鼎王', deptName: '無老鍋' },
        { baseName: '承億', deptName: 'BARKAO' },
        { baseName: 'H2O', deptName: '特處' },
        { baseName: 'H2O', deptName: 'H2O 特處' },
        { baseName: '驛館', deptName: '回洗' },
        { baseName: '驛館', deptName: '回洗部' },
        { baseName: '只特處', deptName: '特處' },
    ]);
    assert.equal(isWashHiddenDepartment('特處'), true);
    assert.equal(isWashHiddenDepartment('H2O 特處'), true);
    assert.equal(isWashHiddenDepartment('回洗'), true);
    assert.equal(isWashHiddenDepartment('回洗部'), true);
    assert.equal(isWashHiddenDepartment('房務'), false);
    assert.equal(isWashHiddenDepartment('西餐'), false);
    assert.deepEqual(hotels, [
        { hotel: '驛館', departments: ['房務', '法餐', '酒吧'] },
        { hotel: '夏登', departments: ['餐廳'] },
        { hotel: 'H2O', departments: ['房務', '西餐'] },
        { hotel: '鼎王', departments: ['七賢', '無老鍋'] },
        { hotel: '承億', departments: ['BARKAO'] },
    ]);
    assert.deepEqual(excluded.map(row => `${row.hotel} ${row.department}`), [
        '驛館 回洗', '驛館 回洗部', 'H2O 特處', 'H2O H2O 特處', '只特處 特處',
    ]);
});

test('submit keeps only qty > 0 and rejects an empty sheet', () => {
    assert.deepEqual(collectWashItems({ 羽毛被: '2', 枕頭: '', 床墊: '0', 毛毯: 3, 桌裙: '4' }), [
        { item: '羽毛被', qty: 2 },
        { item: '毛毯', qty: 3 },
        { item: '桌裙', qty: 4 },
    ]);
    assert.throws(() => collectWashItems({ 羽毛被: '0' }), /至少填一項/);
    assert.throws(() => collectWashItems({ 羽毛被: '1.5' }), /正整數/);
});

test('a temporary item is submitted with the wash record and is not added to the fixed list', () => {
    assert.equal(WASH_ITEMS.includes('方巾'), false);
    assert.deepEqual(collectWashItems({ 羽毛被: '2', 方巾: '6' }), [
        { item: '羽毛被', qty: 2 },
        { item: '方巾', qty: 6 },
    ]);
    assert.equal(WASH_ITEMS.length, 22);
    assert.equal(washItemAlreadyListed('床裙'), true);
    assert.equal(washItemAlreadyListed('方巾', ['方巾']), true);
    assert.equal(washItemAlreadyListed('方巾'), false);
});
