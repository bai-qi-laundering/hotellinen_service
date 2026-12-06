import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {wasManuallyDeleted,mergeReceiptAfterDeletion,matchesDeletedBackup,suppressedByWholeDeletedReceipt,applyWholeDeletedReceiptRevival,wholeDeletedReceiptForDept,parseTaipeiDateTime,laterInventoryStamp} from '../logistics-items.js';
import {rowsForPeriod} from '../firebase-signature/functions/lib/auto-close.js';
import {signatureCoverage} from '../firebase-signature/functions/lib/billing-run.js';

test('a removed inventory item remains absent when logistics reloads it', () => {
 const receipt={manualItemDeleted:true,items:[{itemName:'浴巾',originalQty:'8',actualQty:'8'}],
  deletedBackupItems:[{itemName:'床單',inventoryItemName:'床單',originalQty:'5'}]};
 const fromInventory=[{itemName:'床單',originalQty:'5'}, {itemName:'浴巾',originalQty:'8'}];
 assert.deepEqual(fromInventory.filter(item=>!wasManuallyDeleted(receipt,item)).map(item=>item.itemName),['浴巾']);
 assert.equal(wasManuallyDeleted({...receipt,manualItemDeleted:false},fromInventory[0]),false);
 assert.throws(()=>mergeReceiptAfterDeletion(receipt,fromInventory),/後台刪除/);
 assert.deepEqual(mergeReceiptAfterDeletion(receipt,[{itemName:'浴巾',originalQty:'8',actualQty:'8',loadedActualQty:'8'}]).map(i=>i.itemName),['浴巾']);
});

test('item deletion still matches half-width, full-width and aliases', () => {
 const receipt={manualItemDeleted:true,items:[],deletedBackupItems:[{itemName:'方巾Ａ',inventoryItemName:'浴巾',itemNameAliases:['大浴巾']}]};
 assert.equal(wasManuallyDeleted(receipt,{itemName:'方巾A'}),true);
 assert.equal(wasManuallyDeleted(receipt,{itemName:'浴　巾'}),true);
 assert.equal(wasManuallyDeleted(receipt,{itemName:'大浴巾'}),true);
 assert.equal(wasManuallyDeleted(receipt,{itemName:'被套'}),false);
 assert.equal(matchesDeletedBackup(receipt,{itemName:'被套'}),false);
});

const xidaWholeDeleted={
 manualDeletedReceipt:true,manualItemDeleted:false,items:[],deletedAt:'2026-12-05 10:14:00',
 deletedBackupItems:[{itemName:'浴巾',inventoryItemName:'浴巾',originalQty:'10',actualQty:'10'}]
};

test('inventory added after a whole-deleted receipt stays visible and can be signed', () => {
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'浴巾',inventoryUpdatedAt:'2026-12-06 08:00:00'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'浴 巾',inventoryUpdatedAt:'2026-12-06 08:00:00'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'床單',inventoryUpdatedAt:'2026-12-05 10:14:00'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'床單',inventoryUpdatedAt:'2026-12-05 10:13:59'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'床單',inventoryUpdatedAt:'2026-12-06 08:00:00'}),false);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'被套',inventoryUpdatedAt:'2026/12/6 上午8:00:00'}),false);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'枕套',inventoryUpdatedAt:'2026-12-06T00:00:01.000Z'}),false);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'毛巾',inventoryUpdatedAt:''}),false);
 assert.equal(parseTaipeiDateTime('2026-12-05T02:14:00.000Z'),parseTaipeiDateTime('2026-12-05 10:14:00'));
 assert.equal(parseTaipeiDateTime('2026/12/5\u2009上午10:14:00'),parseTaipeiDateTime('2026-12-05 10:14:00'));
 assert.equal(parseTaipeiDateTime('2026/12/5 下午10:15:00'),Date.parse('2026-12-05T14:15:00.000Z'));
 assert.equal(parseTaipeiDateTime('12/5/2026, 10:14:00\u202fAM'),parseTaipeiDateTime('2026-12-05 10:14:00'));
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'床單',inventoryUpdatedAt:'2026/12/5\u2009上午10:13:00'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'被套',inventoryUpdatedAt:'2026/12/6\u2009上午8:00:00'}),false);
 assert.equal(suppressedByWholeDeletedReceipt(xidaWholeDeleted,{itemName:'枕套',inventoryUpdatedAt:'2026-12-05T02:14:00.000Z'}),true);
 const signed=[{itemName:'床單',originalQty:'4',actualQty:'4',loadedActualQty:'4'},{itemName:'被套',originalQty:'2',actualQty:'2',loadedActualQty:'2'},{itemName:'枕套',originalQty:'2',actualQty:'2',loadedActualQty:'2'}];
 assert.throws(()=>mergeReceiptAfterDeletion(xidaWholeDeleted,[{itemName:'浴巾',originalQty:'10',actualQty:'10'}]),/這張物流單已在後台刪除/);
 assert.throws(()=>mergeReceiptAfterDeletion(xidaWholeDeleted,[...signed,{itemName:'方巾Ａ',inventoryItemName:'浴巾'}]),/後台刪除/);
 const items=mergeReceiptAfterDeletion(xidaWholeDeleted,signed);
 assert.deepEqual(items.map(item=>item.itemName),['床單','被套','枕套']);
 assert.equal(items.some(item=>item.loadedActualQty),false);
 const update={items};
 applyWholeDeletedReceiptRevival(update,xidaWholeDeleted);
 assert.equal(update.manualDeletedReceipt,false);
 assert.equal(update.manualItemDeleted,true);
 assert.equal(update.deletedBackupItems[0].itemName,'浴巾');
 const signatureOnly={driverSig:'driver'};
 applyWholeDeletedReceiptRevival(signatureOnly,xidaWholeDeleted);
 assert.equal(signatureOnly.manualDeletedReceipt,undefined);
 assert.equal(Object.hasOwn(signatureOnly,'items'),false);
});

test('alias tombstones keep the newest deletion and every backed-up item', () => {
 const folded=wholeDeletedReceiptForDept([
  {manualDeletedReceipt:true,deletedAt:'2026-12-05 09:00:00',deletedBackupItems:[{itemName:'浴巾'}]},
  {manualDeletedReceipt:true,deletedAt:'2026-12-05 10:14:00',deletedBackupItems:[{itemName:'方巾Ａ'}]}
 ]);
 assert.equal(folded.deletedAt,'2026-12-05 10:14:00');
 assert.equal(suppressedByWholeDeletedReceipt(folded,{itemName:'方巾A',inventoryUpdatedAt:'2026-12-06 08:00:00'}),true);
 assert.equal(suppressedByWholeDeletedReceipt(folded,{itemName:'床單',inventoryUpdatedAt:'2026-12-05 09:30:00'}),true);
 assert.equal(laterInventoryStamp('2026-12-05 09:00:00','2026/12/5 上午10:14:00'),'2026/12/5 上午10:14:00');
});

test('a revived receipt bills only its signed items', () => {
 const revived={date:'2026-12-06',hotelKeyword:'喜達絲',deptName:'房務',manualDeletedReceipt:false,manualItemDeleted:true,clientSig:'hotel',driverSig:'driver',
  items:[{itemName:'床單',actualQty:'4'},{itemName:'被套',actualQty:'2'},{itemName:'枕套',actualQty:'2'}],
  deletedBackupItems:[{itemName:'浴巾',actualQty:'10'}]};
 const stillDeleted={...revived,manualDeletedReceipt:true,items:[],clientSig:'',driverSig:''};
 const rows=rowsForPeriod([{id:'2026-12-06_喜達絲_房務',data:revived}],'喜達絲','2026-12-01','2026-12-31');
 assert.deepEqual(rows.map(row=>row.item),['床單','被套','枕套']);
 assert.equal(rowsForPeriod([{id:'gone',data:stillDeleted}],'喜達絲','2026-12-01','2026-12-31').length,0);
 assert.equal(signatureCoverage([{id:'2026-12-06_喜達絲_房務',data:revived}],'喜達絲','2026-12-01','2026-12-31').signedReceiptCount,1);
 assert.equal(signatureCoverage([{id:'gone',data:stillDeleted}],'喜達絲','2026-12-01','2026-12-31').signedReceiptCount,0);
});

test('logistics screen applies deletion marks on reload and on both signing paths', () => {
 const html=fs.readFileSync(new URL('../logistics.html',import.meta.url),'utf8');
 assert.match(html,/wasManuallyDeleted\(savedDept, invItem\)\) continue/);
 assert.match(html,/suppressedByWholeDeletedReceipt\(wholeDeletedReceiptForDept\(deletedReceiptsByDept\.get\(invItem\.deptName\)\), invItem\)\) continue/);
 assert.equal(html.includes('manuallyDeletedDepts.has(invItem.deptName)'),false);
 assert.equal((html.match(/mergeReceiptAfterDeletion\(/g)||[]).length,3);
 assert.equal((html.match(/applyWholeDeletedReceiptRevival\(/g)||[]).length,2);
 assert.match(html,/live\.length \? live : existing/);
 assert.match(html,/if \(!target\.prior\)/);
 assert.equal(html.includes('mergeSignedItems('),false);
 const source=fs.readFileSync(new URL('../logistics-items.js',import.meta.url),'utf8');
 assert.match(source,/update\.manualDeletedReceipt = false/);
 assert.match(source,/update\.manualItemDeleted = true/);
});
