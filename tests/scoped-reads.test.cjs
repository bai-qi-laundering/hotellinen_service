const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
vm.runInThisContext(fs.readFileSync('firebase-signature/functions/lib/flower-branch.js','utf8'));
vm.runInThisContext(fs.readFileSync('scoped-reads.js','utf8'));
const S=ScopedReads,api={collection:(_,name)=>name,where:(field,op,value)=>({field,op,value}),query:(name,...filters)=>({name,filters})};
const template=[{baseName:'花季',deptName:'Ｃ館 房務',hotel:'花季Ｃ館 房務'},{baseName:'富野汽旅',deptName:'房務',hotel:'富野汽旅 房務'},{baseName:'鉑麗',deptName:'房務',hotel:'鉑麗 房務'}];
assert.equal(S.norm(' 花季 Ｃ館　房務 '),S.norm('花季C館房務'));
assert(S.names(template,'鉑','inventory').includes('鉑麗 房務'));
assert(S.names(template,'富野','logistics').includes('富野'));
assert(S.names(template,'富野','logistics').includes('富野汽旅'));
assert(S.names(template,'花季','logistics').includes('花季Ｃ館'));
const washOnly=[{baseName:'富野',deptName:'回洗',hotel:'富野 回洗'},{baseName:'富野汽旅',deptName:'回洗',hotel:'富野汽旅 回洗'}];
const funoWash=S.names(washOnly,'富野','logistics');
assert(funoWash.includes('富野'));
assert(!funoWash.includes('富野汽旅'));
const kisenWash=S.names(washOnly,'富野汽旅','logistics');
assert(kisenWash.includes('富野汽旅'));
assert(!kisenWash.includes('富野'));
const withHousekeeping=[...washOnly,{baseName:'富野汽旅',deptName:'房務',hotel:'富野汽旅 房務'}];
assert(S.names(withHousekeeping,'富野','logistics').includes('富野汽旅'));
assert(S.names(withHousekeeping,'富野汽旅','logistics').includes('富野'));
assert.deepEqual(S.queries(api,{},'x','2026-11-15','2026-11-18',{field:'hotel',values:[]}),[]);
const domeOld=[{baseName:'巨蛋',deptName:'房務',hotel:'巨蛋 房務'},{baseName:'巨蛋一般',deptName:'一般處理',hotel:'巨蛋一般 一般處理'}];
const domeMerged=[{baseName:'巨蛋',deptName:'房務',hotel:'巨蛋 房務'},{baseName:'巨蛋',deptName:'一般處理',hotel:'巨蛋 一般處理'}];
assert(S.names(domeOld,'巨蛋一般','inventory').includes('巨蛋一般 一般處理'));
assert(S.names(domeMerged,'巨蛋','inventory').includes('巨蛋一般 一般處理'));
assert(S.names(domeMerged,'巨蛋一般','inventory').includes('巨蛋一般 一般處理'));
assert.equal(S.adminValues(domeOld,'巨蛋一般','inventory').includes('巨蛋一般 一般處理'), true);
assert.equal(S.adminValues(template,'鉑','inventory').includes('鉑麗 房務'), true);
// 範本沒有的客戶：不能只查關鍵字本身，否則「客戶 部門」的舊單不會出現。
assert.equal(S.adminValues(template,'測試館','inventory'), null);
assert.equal(S.adminValues(template,'測試館 房務','inventory'), null);
assert.equal(S.adminValues(template,'','inventory'), null);
assert.throws(()=>S.dates('2026-11-18','2026-11-15'));
const days=S.dates('2026-01-31','2026-02-01');assert(days.includes('2026/2/1'));assert(!days.includes('2026-02-02'));
for(const field of ['hotel','hotelKeyword','customerKey']){
 const plans=S.queries(api,{},'records','2026-11-15','2026-11-18',{field,values:Array.from({length:47},(_,i)=>'hotel'+i)});
 assert(plans.length);
 for(const query of plans){
  assert(query.filters.some(f=>f.field===field));
  const date=query.filters.find(f=>f.field==='date');assert(date);assert(!date.value.some(v=>v.includes('11-19')));
  assert(query.filters.reduce((n,f)=>n*(f.op==='in'?f.value.length:1),1)<=30);
 }
}
(async()=>{
 let calls=0; const result=await S.read({...api,getDocsFromServer:async()=>{calls++;throw Error('offline')}},{},'records','2026-11-18','2026-11-18',{field:'hotel',values:['鉑麗 房務']}).catch(e=>e.message);
 assert.equal(result,'offline');assert.equal(calls,1,'failed reads must never retry an unfiltered collection');
 console.log('Scoped query plans, aliases, date boundaries and no broad fallback: PASS');
})();
