const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const context=vm.createContext({module:{exports:{}},Date});
vm.runInContext(fs.readFileSync('firebase-signature/functions/lib/flower-branch.js','utf8'),context);
vm.runInContext(fs.readFileSync('inventory-batch-state.js','utf8'),context);
const batch=context.module.exports;
const plain=value=>JSON.parse(JSON.stringify(value));

test('花季 A館 and C館 lock dates separately; other hotels stay shared',()=>{
 assert.equal(batch.key('花季Ａ館 房務'),'花季A館');
 assert.equal(batch.key('花季 C館 制服'),'花季C館');
 assert.notEqual(batch.key('花季Ａ館 房務'),batch.key('花季Ｃ館 房務'));
 assert.equal(batch.key('花季 餐廳'),'花季餐廳');
 assert.equal(batch.key('承億休閒'),'承億');
 assert.equal(batch.key('承億健身房'),'承億');
 assert.equal(batch.key('日航休閒中心'),'日航');
 assert.equal(batch.key('日航休閒'),'日航');
 assert.equal(batch.key('承億健身房 健身房'),'承億');
 assert.equal(batch.key('日航休閒中心 休閒中心'),'日航');
 assert.equal(batch.key('日航休閒中心 特處'),'日航');
 assert.equal(batch.key('日航 特處'),'日航特處');
 assert.equal(batch.key('捷中正 房務'),'捷中正房務');
});
test('the next daily previous-day document follows the signed receipt',()=>{
 const target=day=>batch.day(new Date(new Date(day+'T12:00:00').getTime()-86400000).toISOString());
 assert.equal(batch.nextDate('2026-11-21',target),'2026-11-22');
});
test('daily schedule advances only once after the signed receipt',()=>{
 const target=day=>batch.day(new Date(new Date(day+'T12:00:00').getTime()+86400000).toISOString());
 assert.equal(batch.nextDate('2026-11-24',target),'2026-11-25');
});
test('fixed delivery schedule can still choose a later valid day',()=>{
 const target=day=>day==='2026-11-24'?'2026-11-26':'2026-11-28';
 assert.equal(batch.nextDate('2026-11-24',target),'2026-11-26');
});
test('one signature advances once; the other signature on the same car does not unlock',()=>{
 const first=batch.signedPatch(null,{date:'2026-11-23',id:'receipt-A'},1);
 assert.deepEqual(plain(first),{latestSignedReceiptDate:'2026-11-23',latestSignedReceiptId:'receipt-A',lockedDate:'',lockedDepartment:'',departmentLockedDates:null,latestCloseReason:'signature',updatedAt:1});
 assert.equal(batch.signedPatch({...first,lockedDate:'2026-11-24'},{date:'2026-11-23',id:'receipt-B'},2),null);
 assert.equal(batch.signedPatch(first,{date:'2026-11-22',id:'older'},2),null);
 assert.equal(batch.signedPatch({...first,lockedDate:'2026-11-24'},{date:'2026-11-24',id:'next'},3).lockedDate,'');
});
test('the first save locks; a stale device cannot write yesterday after another receipt',()=>{
 const target=day=>day;
 const state={latestSignedReceiptDate:'2026-11-22',lockedDate:''};
 assert.equal(batch.validate(state,'2026-11-23',target).lockedDate,'2026-11-23');
 assert.equal(batch.validate({...state,lockedDate:'2026-11-23'},'2026-11-23',target),null);
 const signed={...state,...batch.signedPatch({...state,lockedDate:'2026-11-23'},{date:'2026-11-23',id:'next'},2)};
  assert.throws(()=>batch.validate(signed,'2026-11-23',target),/目前只能寫入 2026-11-24/);
 assert.throws(()=>batch.validate(null,'2026-11-23',target),/尚未建立已簽收批次/);
});
test('自動結單解鎖後能選 12/2，第一筆才固定所選日期',()=>{
 const state={latestSignedReceiptDate:'2026-11-27',latestCloseReason:'automatic',lockedDate:''};
 const proposed=day=>day==='2026-11-27'?'2026-11-28':'2026-11-29';
 assert.equal(batch.nextDate('2026-11-27',proposed),'2026-11-28');
 const choice=batch.validate(state,'2026-12-02',proposed,'餐廳','餐廳',proposed);
 assert.equal(choice.lockedDate,'2026-12-02');
 assert.equal(choice.lockedDepartment,'餐廳');
 assert.equal(batch.validate({...state,...choice},'2026-12-02',proposed,'餐廳','餐廳',proposed),null);
 assert.throws(()=>batch.validate({...state,...choice},'2026-12-03',proposed,'餐廳','餐廳',proposed),/目前只能寫入 2026-12-02/);
 assert.throws(()=>batch.validate(state,'2026-11-27',proposed,'餐廳','餐廳',proposed),/目前只能寫入 2026-11-28/);
});

test('receipt and all inventory save routes use the shared state',()=>{
 const sign=fs.readFileSync('logistics.html','utf8'),inventory=fs.readFileSync('index.html','utf8'),sendwash=fs.readFileSync('sendwash-verification.js','utf8');
 assert.match(sign,/const batchSnapshot=needsBatch\?await tx\.get\(batchRef\)/);
 assert.match(sign,/if\(patch\)tx\.set\(batchRef,patch/);
 assert.match(inventory,/window\.inventoryBatchGuard\(tx,dateStr,category\)/);
 assert.match(inventory,/if\(InventoryDateLock\.hotel\(hotel\)\)return \(\)=>\{\}/);
 assert.match(sendwash,/window\.inventoryBatchGuard\(tx,date,hotel\)/);
});

test('a hotel sheet schedule takes priority over its default department and code fallback',()=>{
 const rows=[{hotel:'驛館',department:'房務',days:[0,2,4,6],rule:'收件後的下一個收送日'}];
 const sendwash=require('../sendwash-core.js');
 const scheduled=batch.scheduleDepartment('驛館','房務',rows);
 assert.equal(scheduled,'房務');
 assert.equal(batch.scheduleDepartment('驛館','房務',[{...rows[0],department:'制服'}]),'房務');
 assert.equal(sendwash.targetDate('驛館',scheduled,'2026-11-29',rows),'2026-12-01');
 assert.equal(batch.scheduleDepartment('驛館','房務',[]),'房務');
 assert.equal(sendwash.targetDate('驛館','房務','2026-11-29',[]),'2026-11-30');
 assert.equal(batch.scheduleDepartment('驛館','房務',[{...rows[0],department:'房務部'},...rows]),'房務部');
 assert.equal(batch.scheduleDepartment('H2O','房務',[{...rows[0],hotel:'H2O',department:'制服'}]),'房務');
 const page=fs.readFileSync('index.html','utf8');
 assert.equal((page.match(/InventoryBatchState\\.scheduleDepartment\\(scheduleBase,getDefaultDept\\(scheduleBase\\),deliverySchedules\\)/g)||[]).length,2);
 assert.ok(page.includes('await InventorySave.withTimeout(window.refreshDeliverySchedules()'));
 assert.ok(page.includes("read('getDeliverySchedules')"));
});

test('驛館 法餐 11/28 signing opens Tuesday 12/1 even when room opens Sunday 11/29',()=>{
 const sendwash=require('../sendwash-core.js');
 const schedules=[
  {hotel:'驛館',department:'房務',days:[0,2,4,6],rule:'收件後的下一個收送日'},
  {hotel:'驛館',department:'法餐',days:[2,4,6],rule:'收件後的下一個收送日'}
 ];
 const target=dept=>day=>sendwash.targetDate('驛館',dept,day,schedules);
 const initial={latestSignedReceiptDate:'2026-11-28',lockedDate:''};
 assert.equal(batch.departmentDate(initial,'房務','房務',target('房務'),target('房務')),'2026-11-29');
 assert.equal(batch.departmentDate(initial,'法餐','房務',target('法餐'),target('房務')),'2026-12-01');
 assert.throws(()=>batch.validate(initial,'2026-11-29',target('法餐'),'法餐','房務',target('房務')),/2026-12-01/);
 const first=batch.validate(initial,'2026-11-29',target('房務'),'房務','房務',target('房務'));
 const roomLocked={...initial,...first};
 assert.equal(batch.departmentDate(roomLocked,'法餐','房務',target('法餐'),target('房務')),'2026-12-01');
 const restaurant=batch.validate(roomLocked,'2026-12-01',target('法餐'),'法餐','房務',target('房務'));
 assert.deepEqual(plain(restaurant.departmentLockedDates),{'法餐':'2026-12-01'});
 assert.equal(batch.validate({...roomLocked,departmentLockedDates:restaurant.departmentLockedDates},'2026-12-01',target('法餐'),'法餐','房務',target('房務')),null);
 const restaurantFirst={...initial,...batch.validate(initial,'2026-12-01',target('法餐'),'法餐','房務',target('房務'))};
 assert.equal(batch.departmentDate(restaurantFirst,'房務','房務',target('房務'),target('房務')),'2026-11-29');
 assert.equal(batch.validate(restaurantFirst,'2026-11-29',target('房務'),'房務','房務',target('房務')).departmentLockedDates['房務'],'2026-11-29');
 assert.equal(batch.departmentDate({...initial,lockedDate:'2026-11-29'},'法餐','房務',target('法餐'),target('房務')),'2026-12-01');
 assert.equal(batch.departmentDate({...initial,lockedDate:'2026-11-30'},'法餐','房務',target('法餐'),target('房務')),'2026-11-30');
 const next=batch.signedPatch({...roomLocked,departmentLockedDates:restaurant.departmentLockedDates},{date:'2026-11-29',id:'receipt-next'},2);
 assert.equal(next.departmentLockedDates,null);
});

test('花季制服可依實際送回日期登記，其餘部門維持各館簽收鎖定',()=>{
 assert.equal(batch.usesReceiptLock('花季','制服'),false);
 assert.equal(batch.usesReceiptLock('花季','制服部'),false);
 assert.equal(batch.usesReceiptLock('花季','房務'),true);
 assert.equal(batch.usesReceiptLock('花季','餐廳'),true);
 assert.equal(batch.usesReceiptLock('花季Ａ館','房務'),true);
 assert.equal(batch.usesReceiptLock('花季Ｃ館','房務'),true);
 assert.equal(batch.usesReceiptLock('花季Ａ館','制服'),false);
 assert.equal(batch.usesReceiptLock('花季Ｃ館','制服'),false);
});

test('已進物流的無簽名單逾兩日自動結單，才能解除 11/27 日期鎖',()=>{
 const state={latestSignedReceiptDate:'2026-11-26',lockedDate:'2026-11-27',lockedDepartment:'餐廳'};
 const receipt={id:'2026-11-27_禾寓_餐廳',date:'2026-11-27',items:[{itemName:'口布',originalQty:'1'}]};
 const closeAt=Date.parse('2026-11-27T12:00:00+08:00')+2*86400000;
 assert.equal(batch.autoClosePatch(state,receipt,closeAt-1),null);
 assert.equal(batch.autoClosePatch(state,{...receipt,items:[]},closeAt),null);
 assert.equal(batch.autoClosePatch(state,{...receipt,manualDeletedReceipt:true},closeAt),null);
 assert.equal(batch.autoClosePatch({...state,lockedDate:'2026-11-28'},receipt,closeAt),null);
 const patch=batch.autoClosePatch(state,receipt,closeAt);
 assert.equal(patch.latestSignedReceiptDate,'2026-11-27');
 assert.equal(patch.latestCloseReason,'automatic');
 assert.equal(patch.lockedDate,'');
 assert.equal(patch.departmentLockedDates,null);
 assert.equal(batch.autoClosePatch({...state,latestSignedReceiptDate:'2026-11-28'},receipt,closeAt),null);
 const page=fs.readFileSync('index.html','utf8');
 assert.match(page,/InventoryBatchState\.autoClosePatch\(stateSnapshot\.data\(\),found,now\)/);
});

test('H2O uniform bypasses the shared receipt date while the other departments remain locked',()=>{
 assert.equal(batch.usesReceiptLock('H2O','制服'),false);
 assert.equal(batch.usesReceiptLock('Ｈ２Ｏ','制服部'),false);
 assert.equal(batch.usesReceiptLock('H2O','房務'),true);
 assert.equal(batch.usesReceiptLock('日航','制服'),true);
 const page=fs.readFileSync('index.html','utf8'),sign=fs.readFileSync('logistics.html','utf8');
 assert.match(page,/InventoryBatchState\.usesReceiptLock\(baseName,department\)&&activeBatchFor\(baseName\)/);
 assert.match(page,/InventoryBatchState\.usesReceiptLock\(base,row\.deptName\)\)return \(\)=>\{\}/);
 assert.match(sign,/InventoryBatchState\.usesReceiptLock\(written\.batchHotel,targetDept\)/);
});
