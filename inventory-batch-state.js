/* One receipt cursor and one inventory date per physical hotel.
 * 花季 A館 and C館 are separate dates; the shared FlowerBranch module decides the key. */
(function(root){
 const normalize=value=>String(value||'').normalize('NFKC').replace(/\s/g,'');
 const key=hotel=>{
  const branch=root.FlowerBranch&&root.FlowerBranch.batchKey(hotel);
  if(branch)return branch;
  const name=normalize(hotel);
  // These departments have their own inventory names, but ride on the parent hotel's receipt.
  if(name==='承億休閒'||name==='承億健身房')return '承億';
  if(name==='日航休閒'||name==='日航休閒中心')return '日航';
  return name;
 };
 const usesReceiptLock=(base,department)=>!(/^制服(?:部)?$/.test(normalize(department)) && (normalize(base)==='H2O'||/^花季(?:[AC]館)?$/.test(normalize(base))));
 const scheduleDepartment=(base,preferred,schedules)=>{
  const configured=(Array.isArray(schedules)?schedules:[]).filter(row=>
   key(row.hotel)===key(base)&&usesReceiptLock(base,row.department));
  const dept=value=>normalize(value).replace(/^(房務|餐飲)部$/,'$1');
  const matching=configured.find(row=>dept(row.department)===dept(preferred));
  return matching?.department||preferred;
 };
 const day=value=>{const m=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})/);return m?m[0]:'';};
 const addDays=(value,amount)=>{const [y,m,d]=value.split('-').map(Number),date=new Date(y,m-1,d);date.setDate(date.getDate()+amount);return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;};
 function nextDate(receiptDate,targetForDay){
  const last=day(receiptDate);if(!last)throw Error('找不到已簽收單據日期');
  // The existing schedule receives a reference day and already advances it when needed.
  // Starting at last + 1 advances daily hotels twice (signed 24th -> 26th).
  for(let offset=0;offset<=60;offset++){
   const next=day(targetForDay(addDays(last,offset)));
   if(next>last)return next;
  }
  throw Error('找不到下一批單據日期，請由後台檢查收送規則');
 }
 function signedPatch(state,receipt,now){
  const date=day(receipt.date),previous=day(state?.latestSignedReceiptDate);
  if(!date||!receipt.id)throw Error('簽收單據缺少日期或識別碼');
  if(previous>=date)return null; // The other party or department signing the same car must not unlock a batch.
  return {latestSignedReceiptDate:date,latestSignedReceiptId:receipt.id,lockedDate:'',lockedDepartment:'',departmentLockedDates:null,updatedAt:now};
 }
 function departmentDate(state,department,primary,targetForDay,primaryTargetForDay){
  const expected=nextDate(state.latestSignedReceiptDate,targetForDay);
  const ownLock=day(state.departmentLockedDates?.[normalize(department)]);
  if(ownLock)return ownLock;
  const shared=day(state.lockedDate);
  if(!shared)return expected;
  const anchor=nextDate(state.latestSignedReceiptDate,primaryTargetForDay||targetForDay);
  // An older lock without a department may be a back-office date override.
  if(!state.lockedDepartment&&shared!==anchor)return shared;
  const owner=normalize(state.lockedDepartment||primary);
  return owner===normalize(department)||shared===expected?shared:expected;
 }
 function validate(state,date,targetForDay,department,primary,primaryTargetForDay){
  if(!state?.latestSignedReceiptDate)throw Error('此飯店尚未建立已簽收批次，請由後台核對，現場暫停新增數量');
  const expected=department?departmentDate(state,department,primary,targetForDay,primaryTargetForDay):
   day(state.lockedDate)||nextDate(state.latestSignedReceiptDate,targetForDay);
  if(day(date)!==expected)throw Error(`此飯店目前只能寫入 ${expected} 的單據，請返回重新開啟飯店`);
  if(day(state.lockedDate)===expected||day(state.departmentLockedDates?.[normalize(department)])===expected)return null;
  if(state.lockedDate)return {departmentLockedDates:{[normalize(department)]:expected},lockedAt:Date.now()};
  return {lockedDate:expected,lockedDepartment:normalize(department),lockedAt:Date.now()};
 }
 const api={key,usesReceiptLock,scheduleDepartment,departmentDate,day,nextDate,signedPatch,validate};
 if(typeof module==='object'&&module.exports)module.exports=api;else root.InventoryBatchState=api;
})(typeof window==='object'?window:globalThis);
