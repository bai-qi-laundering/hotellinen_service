import {manualReferenceHtml} from './manual-invoice-reference.js?v=20261128-manual-invoice';
import {resolveInvoiceIssuer} from './firebase-signature/functions/lib/invoice-issuer.js?v=20261129-issuer-sheet';
import {ledger,applyLedger,invoiceState,matchesLedgerFilter,paymentRegistered} from './receivables-core.js?v=20261215-ledger';
import {collapseCasesByBillingMonth} from './statement-case.js?v=20261230-month-dedupe';
import {buildLedgerWorkbook} from './receivables-export.js?v=20261215-ledger';
import {formatCardAmount,statementDeleteBlockReason,statementDeleteConfirmText} from './statement-case.js?v=20261230-month-dedupe';
import {createFirestoreRepository,createLocalRepository} from './statement-store.js?v=20261230-month-dedupe';
import {defaultItemDescription,missingTaxIdMessage,resolveItemDescription} from './firebase-signature/functions/lib/einvoice-amount.js?v=20261230-combine-email';
import {clientProfileAliases} from './firebase-signature/functions/lib/logistics-items.js?v=20261230-combine-email';
import {ledgerInvoiceLines} from './firebase-signature/functions/lib/einvoice-failure.js?v=20261128-invoice-date';
import {pinnedBillingGroup} from './firebase-signature/functions/lib/auto-close.js?v=20261202-first-day';
import {initializeApp} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js';
import * as fs from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js';
import {getAuth,GoogleAuthProvider,signInWithPopup} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js';
import {getFunctions,httpsCallable} from 'https://www.gstatic.com/firebasejs/10.13.0/firebase-functions.js';
const app=initializeApp({apiKey:'AIzaSyBEXcnXOKRags29CvhM6TKe3N-zty-ela4',authDomain:'hotel-inventory-3a1ad.firebaseapp.com',projectId:'hotel-inventory-3a1ad',appId:'1:363844184412:web:66cdd6425d53bde75f3999'},'receivables');
const db=fs.initializeFirestore(app,{localCache:fs.memoryLocalCache(),experimentalForceLongPolling:true,useFetchStreams:false});
const repo=createFirestoreRepository(db,fs,localStorage);
const root=document.getElementById('receivables');
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const PAYMENT_CONFIG=[{"name":"洲際","issuer":"百麒國際","method":"transfer","order":3,"taxId":"91097496","title":"遠洋投資(股)公司高雄分公司"},{"name":"然一","issuer":"百麒國際","method":"transfer","order":4,"taxId":"59269713","title":"御盟酒店(股)公司灣區分公司"},{"name":"然一-客衣","issuer":"百麒國際","method":"transfer","order":5,"taxId":"59269713","title":"御盟酒店(股)公司灣區分公司"},{"name":"驛館","issuer":"百麒國際","method":"transfer","order":6,"taxId":"92165561","title":"御盟國際驛館(股)公司高雄營業所"},{"name":"驛館-餐廳","issuer":"百麒國際","method":"transfer","order":7,"taxId":"92165561","title":"御盟國際驛館(股)公司高雄營業所"},{"name":"H2O","issuer":"百麒國際","method":"transfer","order":8,"taxId":"24978226","title":"水京棧國際酒店(股)公司"},{"name":"萊特薇庭","issuer":"百麒國際","method":"transfer","order":9,"taxId":"51519007","title":"新薇(股)公司"},{"name":"良站前","issuer":"百麒國際","method":"cheque","order":10,"taxId":"27696636","title":"長揚建設(股)公司"},{"name":"良西+良一","issuer":"百麒國際","method":"cheque","order":11,"taxId":"53589534","title":"碧港良居商旅(股)公司"},{"name":"英迪格","issuer":"百麒國際","method":"transfer","order":12,"taxId":"83603127","title":"頭等艙飯店有限公司英迪格分公司"},{"name":"富野","issuer":"百麒國際","method":"transfer","order":13,"taxId":"54534755","title":"富野大飯店(股)公司高雄分公司"},{"name":"帕鉑","issuer":"百麒國際","method":"transfer","order":14,"taxId":"59234476","title":"承崗開發(股)公司"},{"name":"候工所","issuer":"百麒國際","method":"transfer","order":15,"taxId":"94169640","title":"承崗開發(股)公司高雄港分公司"},{"name":"承億藝術","issuer":"百麒國際","method":"transfer","order":16,"taxId":"","title":""},{"name":"天子閤","issuer":"百麒國際","method":"cheque","order":17,"taxId":"54204229","title":"欣城資產開發(股)公司"},{"name":"塩旅","issuer":"百麒國際","method":"cheque","order":18,"taxId":"83154466","title":"泊思餐旅管理顧問有限公司"},{"name":"日航","issuer":"百麒國際","method":"transfer","order":19,"taxId":"94196668","title":"大和飯店管理顧問(股)公司"},{"name":"好地方","issuer":"百麒國際","method":"transfer","order":20,"taxId":"54214520","title":"好地方三多(股)公司"},{"name":"好地方六合館","issuer":"百麒國際","method":"transfer","order":21,"taxId":"89164743","title":"好地方六合(股)公司"},{"name":"文旅","issuer":"百麒國際","method":"transfer","order":22,"taxId":"54196261","title":"好地方飯店(股)公司"},{"name":"文旅七賢館","issuer":"百麒國際","method":"transfer","order":23,"taxId":"93781043","title":"高雄旅居文旅(股)公司七賢分公司"},{"name":"文旅一心館","issuer":"百麒國際","method":"transfer","order":24,"taxId":"90464037","title":"高雄旅居文旅(股)公司"},{"name":"捷中正","issuer":"百麒國際","method":"cheque","order":25,"taxId":"53678682","title":"悅寶企業(股)公司高雄中正分公司"},{"name":"捷站前","issuer":"百麒國際","method":"cheque","order":26,"taxId":"24796632","title":"悅寶企業(股)公司高雄站前分公司"},{"name":"鈞怡","issuer":"百麒國際","method":"cheque","order":27,"taxId":"59256463","title":"鈞晟(股)公司"},{"name":"宮賞","issuer":"百麒國際","method":"cheque","order":28,"taxId":"29025389","title":"宮賞國際(股)公司"},{"name":"家和","issuer":"百麒國際","method":"cheque","order":29,"taxId":"22061748","title":"鈞統興業有限公司"},{"name":"秝芯","issuer":"百麒國際","method":"cheque","order":30,"taxId":"79808746","title":"秝芯旅店"},{"name":"秝二","issuer":"百麒國際","method":"cheque","order":31,"taxId":"42803537","title":"秝芯旅店(股)公司"},{"name":"比歐","issuer":"百麒國際","method":"transfer","order":32,"taxId":"54638055","title":"比歐旅館事業有限公司"},{"name":"河畔","issuer":"百麒國際","method":"transfer","order":33,"taxId":"59701112","title":"河畔文旅(股)公司"},{"name":"駱駝","issuer":"百麒國際","method":"transfer","order":34,"taxId":"54192434","title":"駱駝旅棧(股)公司"},{"name":"媚力泊","issuer":"百麒國際","method":"cheque","order":35,"taxId":"24685592","title":"光力開發實業有限公司"},{"name":"頭等艙","issuer":"百麒國際","method":"transfer","order":36,"taxId":"42989392","title":"頭等艙飯店有限公司高雄站前分公司"},{"name":"喜達絲","issuer":"百麒國際","method":"transfer","order":37,"taxId":"53236645","title":"全球商旅有限公司"},{"name":"癮室","issuer":"百麒國際","method":"transfer","order":38,"taxId":"80664084","title":"癮室(股)公司"},{"name":"鴨點棧-華夏","issuer":"百麒國際","method":"transfer","order":39,"taxId":"62163056","title":"高禾鴨有限公司"},{"name":"鴨點棧-明誠","issuer":"百麒國際","method":"transfer","order":40,"taxId":"83788047","title":"鴨點棧有限公司"},{"name":"禾寓","issuer":"百麒國際","method":"transfer","order":41,"taxId":"60390153","title":"禾寓餐飲有限公司"},{"name":"高廬","issuer":"百麒國際","method":"transfer","order":42,"taxId":"82682741","title":"高廬餐飲小吃館"},{"name":"禾鮨","issuer":"百麒國際","method":"transfer","order":43,"taxId":"93512646","title":"禾餐飲有限公司"},{"name":"鼎王-七賢店","issuer":"百麒國際","method":"transfer","order":44,"taxId":"53550600","title":"鼎王國際餐飲股份有限公司高雄七賢分公司"},{"name":"鼎王-富國店","issuer":"百麒國際","method":"transfer","order":45,"taxId":"53738226","title":"鼎王國際餐飲股份有限公司高雄富國分公司"},{"name":"無老鍋","issuer":"百麒國際","method":"transfer","order":46,"taxId":"94221603","title":"鼎王國際餐飲股份有限公司無老鍋高雄苓雅分公司"},{"name":"歐遊","issuer":"百麒國際","method":"transfer","order":47,"taxId":"28903562","title":"歐遊國際(股)公司高雄分公司"},{"name":"承億","issuer":"百麒","method":"transfer","order":49,"taxId":"90373873","title":"承億酒店(股)公司"},{"name":"花季","issuer":"百麒","method":"cheque","order":50,"taxId":"28596678","title":"花季飯店事業(股)公司大崗山分公司"},{"name":"巨蛋","issuer":"百富","method":"cheque","order":52,"taxId":"53902289","title":"裕力開發有限公司"},{"name":"老新","issuer":"日聖","method":"cheque","order":54,"taxId":"24667567","title":"老新餐飲有限公司"},{"name":"永心","issuer":"日聖","method":"cheque","order":55,"taxId":"72185131","title":"永心鳳茶有限公司同盟營業所"},{"name":"福客來","issuer":"日聖","method":"transfer","order":56,"taxId":"28616647","title":"福客來中餐廳有限公司"},{"name":"林森","issuer":"日聖","method":"transfer","order":57,"taxId":"28306262","title":"南北樓餐飲事業有限公司"},{"name":"建工","issuer":"日聖","method":"transfer","order":58,"taxId":"53232649","title":"逢友園餐廳有限公司"},{"name":"雅樂十刻","issuer":"日聖","method":"transfer","order":59,"taxId":"60589437","title":"十刻好時光有限公司"},{"name":"雅樂廚苑","issuer":"日聖","method":"transfer","order":60,"taxId":"71456851","title":"怡廚商號"}];
PAYMENT_CONFIG.push({name:'鉑麗',issuer:'百麒國際',method:'transfer',order:9998,taxId:'',title:'',settlement:'月底'});
const ISSUER_ORDER=['百麒國際','百麒','百富','日聖','未設定開票公司'];
const normalizeName=s=>String(s||'').normalize('NFKC').replace(/[\s\-－＋+／/()（）]/g,'').toLowerCase();
let clientSheetRows=null;
function customerConfig(c){
 const name=normalizeName(c.customerKey),l=ledger(c);
 if(!Array.isArray(clientSheetRows))return {issuer:'未設定開票公司',method:c.collectionRecord?.paymentMethod||'',order:9999,title:'',taxId:'',invoiceMethod:'blocked',companyLabel:'開票公司無法確認',canonicalName:'',error:'客戶資料表沒有讀到，無法確認開票公司。請稍後再試。'};
 const resolved=resolveInvoiceIssuer(c.customerKey,{taxId:l?.snapshot?.profile?.taxId,title:l?.snapshot?.profile?.name,rows:clientSheetRows});
 if(resolved.error)return {issuer:'未設定開票公司',method:c.collectionRecord?.paymentMethod||'',order:9999,title:'',taxId:'',invoiceMethod:'blocked',companyLabel:'開票公司無法辨識',canonicalName:'',error:resolved.error};
 const exact=PAYMENT_CONFIG.find(row=>normalizeName(row.name)===name)||(resolved.canonicalName?PAYMENT_CONFIG.find(row=>normalizeName(row.name)===normalizeName(resolved.canonicalName)):null);
 const tax=String(l?.snapshot?.profile?.taxId||'').replace(/\D/g,'');
 const matches=!exact&&tax?PAYMENT_CONFIG.filter(row=>row.taxId===tax):[];
 const same=matches.length&&matches.every(row=>row.issuer===matches[0].issuer&&row.method===matches[0].method);
 const base=exact||(same?matches[0]:null);
 return {issuer:resolved.issuer,method:base?.method||c.collectionRecord?.paymentMethod||'',order:base?.order??9999,title:base?.title||'',taxId:base?.taxId||'',invoiceMethod:resolved.method,companyLabel:resolved.companyLabel,canonicalName:resolved.canonicalName};
}
function invoiceDetails(c){
 const config=customerConfig(c);
 if(config.error)throw Error(config.error);
 if(!['百麒國際','百麒','百富','日聖'].includes(config.issuer))throw Error('尚未設定開票公司，請先確認公司後再登記發票。');
 return {issuer:config.issuer,method:config.invoiceMethod,label:config.invoiceMethod==='electronic'?'電子發票':'手開發票',companyLabel:config.companyLabel};
}
let cases=[],loading=false,available=false,sequence=0;
const localOnly=new URLSearchParams(location.search).get('store')==='local';
const localRepo=localOnly?createLocalRepository(localStorage):null;
function billingMonth(now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).filter(p=>p.type!=='literal').map(p=>[p.type,Number(p.value)]));
 const date=new Date(Date.UTC(parts.year,parts.month-1-(parts.day<=24?1:0),1));
 return date.getUTCFullYear()+'-'+String(date.getUTCMonth()+1).padStart(2,'0');
}
root.innerHTML=`<h2>貨款登記</h2><p>金額沿用已寄送的對帳單，單位：新臺幣元。</p><div class="ledger-tools"><label>月份 <input id="ledger-month" type="month" value="${billingMonth()}"></label><input id="ledger-search" placeholder="搜尋飯店" aria-label="搜尋飯店"><select id="ledger-filter" aria-label="篩選"><option value="">全部</option><option>未開票</option><option>報廢過</option><option>未收款</option><option>已收款</option></select><button id="ledger-export" type="button">匯出 Excel</button><button id="ledger-refresh" type="button">重新整理</button><button id="ledger-einvoice-test" type="button">測試電子發票連線</button></div><div class="ledger-summary" aria-label="本月已寄送帳單統計"><div><span>未開立發票</span><strong id="ledger-uninvoiced">—</strong><span>間</span></div><div><span>未收到款項</span><strong id="ledger-unpaid">—</strong><span>間</span></div></div><p id="ledger-message" role="status"></p><div id="ledger-list"></div><dialog id="ledger-dialog"><form id="ledger-form"><h2 id="ledger-title"></h2><div id="ledger-fields"></div><p id="ledger-error" role="alert"></p><footer><button type="button" id="ledger-cancel">返回</button><button id="ledger-save">儲存</button></footer></form></dialog>`;
const $=id=>document.getElementById('ledger-'+id);
async function timeout(p){let t;try{return await Promise.race([p,new Promise((_,r)=>t=setTimeout(()=>r(Error('雲端讀取逾時，請重試。')),20000))]);}finally{clearTimeout(t);}}
const amountText=n=>Number(n||0).toLocaleString('zh-TW',{maximumFractionDigits:2});
function settlementLabel(c){
 // 1號結帳的區間也是到月底，不能只看結束日：先看產生時記錄的組別，再看固定名單（歐遊、捷中正 1 號）。
 const group=c.autoGeneration?.billingGroup||pinnedBillingGroup(c.customerKey);
 if(group==='1st')return '1號';
 if(group==='25th')return '25號';
 if(group==='month')return '月底';
 const day=Number(String(c.endDate||'').slice(-2));
 if(normalizeName(c.customerKey)===normalizeName('鉑麗'))return '月底';
 const last=new Date(Date.UTC(Number(c.endDate.slice(0,4)),Number(c.endDate.slice(5,7)),0)).getUTCDate();
 return day===last?'月底':day+'號';
}
function renderSummary(){
 const month=$('month').value,entries=collapseCasesByBillingMonth(cases).cases.filter(c=>!c.supersededBy&&c.endDate?.startsWith(month)&&ledger(c));
 const uninvoiced=new Set(),unpaid=new Set();
 for(const c of entries){
  const l=ledger(c),key=normalizeName(c.customerKey||c.customerName||c.id);
  if(invoiceState(c)==='未開票'&&!c.invoiceNumber)uninvoiced.add(key);
  const received=Number(c.collectionRecord?.receivedAmount)||0;
  if(Math.round((l.amount-received)*100)>0)unpaid.add(key);
 }
 $('uninvoiced').textContent=uninvoiced.size;
 $('unpaid').textContent=unpaid.size;
}
function invoiceCellHtml(r,l,history,issueTitle){
 const lines=ledgerInvoiceLines(r.c,{number:l.invoice?.number,date:l.invoice?.date,amount:l.invoice?.amount,version:l.version});
 if(lines.kind==='issued'){
  const bits=[];
  if(lines.date)bits.push(lines.date);
  bits.push(lines.notifyEmail?'已寄送通知':'未寄送通知');
  return '<span class="ledger-invoice-number" title="'+esc(r.invoice)+'">發票號碼 '+esc(lines.number)+'</span>'+(bits.length?'<small class="ledger-invoice-meta">'+esc(bits.join(' · '))+'</small>':'')+'<button data-void-invoice="'+esc(r.c.id)+'" type="button">登記已作廢</button>'+history;
 }
 const reason=lines.failure?'<small class="ledger-invoice-failure">'+esc(lines.failure)+'</small>':'';
 const blocked=l.pending||r.invoice!=='未開票'?'disabled':'';
 // 汎宇 API 不接受的日期（例如超過期限）要到汎宇網站自行開立，再回來登記號碼。
 const website=r.config.invoiceMethod==='electronic'?'<button data-register-invoice="'+esc(r.c.id)+'" type="button" '+blocked+' title="已在汎宇網站自行開立：登記發票號碼，不會再向汎宇開立。">已在汎宇網站開立，登記號碼</button>':'';
 return '<button data-invoice="'+esc(r.c.id)+'" '+blocked+' title="'+issueTitle+'">開立發票</button>'+website+reason+history;
}
function listedRows(){
 const month=$('month').value,q=$('search').value.trim().toLowerCase(),filter=$('filter').value;
 const monthCases=collapseCasesByBillingMonth(cases).cases.filter(c=>!c.supersededBy);
 const rows=monthCases.filter(c=>c.endDate?.startsWith(month)&&ledger(c)).map(c=>({name:c.customerKey||c.customerName,c,invoice:invoiceState(c)})).filter(r=>[r.name,r.c?.customerKey,r.c?.customerName].some(n=>ScopedReads.norm(n).includes(ScopedReads.norm(q)))&&matchesLedgerFilter(r.c,filter));
 rows.forEach(r=>{r.config=customerConfig(r.c);});
 rows.sort((a,b)=>{
  const companyRank=r=>{const index=ISSUER_ORDER.indexOf(r.config.issuer);return index<0?ISSUER_ORDER.length:index;};
  return companyRank(a)-companyRank(b)||a.config.issuer.localeCompare(b.config.issuer,'zh-TW')||Number(a.c.endDate.slice(-2))-Number(b.c.endDate.slice(-2))||a.config.order-b.config.order||a.name.localeCompare(b.name,'zh-TW')||a.c.id.localeCompare(b.c.id);
 });
 return rows;
}
function render(){
 if(!available)return;
 renderSummary();
 const rows=listedRows();
 const totals=rows.reduce((sum,r)=>{const l=ledger(r.c);sum.net+=Number(l.snapshot.totals.afterRebate)||0;sum.tax+=Number(l.snapshot.totals.tax)||0;sum.gross+=l.amount;return sum;},{net:0,tax:0,gross:0});
 const footer='<tfoot><tr><th colspan="4">結算總金額</th><td class="ledger-money">'+amountText(totals.net)+'</td><td class="ledger-money">'+amountText(totals.tax)+'</td><td class="ledger-money"><strong>'+amountText(totals.gross)+'</strong></td><td colspan="7"></td></tr></tfoot>';
 let previousIssuer='';
 $('list').innerHTML=rows.length?'<div class="ledger-table-scroll"><table class="ledger-table"><colgroup><col style="width:56px"><col style="width:174px"><col style="width:188px"><col style="width:56px"><col style="width:86px"><col style="width:86px"><col style="width:90px"><col style="width:142px"><col style="width:100px"><col style="width:142px"><col style="width:112px"><col style="width:88px"><col style="width:100px"><col style="width:230px"></colgroup><thead><tr>'+['結帳日','客戶','開立發票','付款','未稅','稅金','含稅','入帳日','入帳金額','到期日','票號','銀行','分行','備註'].map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>{
 const l=ledger(r.c),v=r.c.collectionRecord||{},disabled=l.pending?'disabled':'';
 const field=(key,type='text')=>'<input data-field="'+key+'" type="'+type+'" value="'+esc(v[key]??'')+'" aria-label="'+esc(r.name+' '+({receivedDate:'入帳日',receivedAmount:'入帳金額',dueDate:'支票到期日',chequeNumber:'支票號碼',bank:'銀行',branch:'分行',remark:'備註'}[key]||key))+'" '+(key==='remark'?'maxlength="300" ':'')+(type==='number'?'min="0" step="0.01" ':'')+disabled+'>';
 const title=l.snapshot.profile?.name||r.config.title||r.c.customerName||'';
 const company=r.config.invoiceMethod==='manual'?r.config.issuer+'（手開）':r.config.issuer;
 const heading=previousIssuer!==r.config.issuer?'<tr class="ledger-company"><th colspan="14">'+esc(company)+'</th></tr>':'';
 previousIssuer=r.config.issuer;
 const history=(r.c.invoiceHistory||[]).length?'<details><summary>作廢紀錄</summary>'+r.c.invoiceHistory.map(h=>'<p>'+esc(h.number)+' · '+esc(h.voidDate||h.at?.slice(0,10)||'')+'<br>'+esc(h.reason)+'</p>').join('')+'</details>':'';
 const issueTitle=r.config.error?r.config.error:r.config.invoiceMethod==='manual'?'手開發票：打開三聯式照抄，再登記手寫發票號碼。不會向汎宇開立。':'確認後向汎宇開立 B2B 電子發票';
 const invoiceCell=invoiceCellHtml(r,l,history,issueTitle);
 const paid=paymentRegistered(r.c);
 return heading+'<tr data-case="'+esc(r.c.id)+'" class="'+[l.pending?'ledger-pending':'',paid?'ledger-paid':''].filter(Boolean).join(' ')+'"><td class="ledger-settlement">'+esc(settlementLabel(r.c))+'</td><td class="ledger-customer"><strong>'+esc(r.name)+'</strong><small>'+esc(title)+'</small></td><td>'+invoiceCell+'</td><td class="ledger-payment">'+esc(r.config.method==='transfer'?'匯款':r.config.method==='cheque'?'支票':'未設定')+'</td><td class="ledger-money">'+amountText(l.snapshot.totals.afterRebate)+'</td><td class="ledger-money">'+amountText(l.snapshot.totals.tax)+'</td><td class="ledger-money"><strong>'+amountText(l.amount)+'</strong></td><td>'+field('receivedDate','date')+'</td><td>'+field('receivedAmount','number')+'</td><td>'+field('dueDate','date')+'</td><td>'+field('chequeNumber')+'</td><td>'+field('bank')+'</td><td>'+field('branch')+'</td><td class="ledger-remark">'+field('remark')+'<button data-collection="'+esc(r.c.id)+'" '+disabled+'>儲存</button><button data-delete="'+esc(r.c.id)+'" type="button">刪除</button><small class="ledger-row-status" role="status"></small></td></tr>';
 }).join('')+'</tbody>'+footer+'</table></div>':'<p>此條件沒有紀錄。</p>';
 $('list').querySelectorAll('[data-invoice]').forEach(b=>b.onclick=()=>open(b.dataset.invoice,'invoice'));
 $('list').querySelectorAll('[data-register-invoice]').forEach(b=>b.onclick=()=>open(b.dataset.registerInvoice,'registerInvoice'));
 $('list').querySelectorAll('[data-void-invoice]').forEach(b=>b.onclick=()=>open(b.dataset.voidInvoice,'voidInvoice'));
 $('list').querySelectorAll('[data-collection]').forEach(b=>b.onclick=()=>saveCollection(b));
 $('list').querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>deleteCase(b.dataset.delete));
}
async function deleteCase(id){
 const c=cases.find(item=>item.id===id);
 if(!c)return;
 const reason=statementDeleteBlockReason(c);
 if(reason){alert(reason);return;}
 if(!confirm(statementDeleteConfirmText(c)))return;
 try{
  await (localOnly?localRepo:repo).remove(id);
  window.parent.postMessage({type:'baiqi-ledger-updated'},location.origin);
  await reload();
 }catch(error){alert(error.message||'刪除失敗，請重試。');}
}
async function saveCollection(button){
 const row=button.closest('tr'),id=button.dataset.collection,c=cases.find(c=>c.id===id),l=ledger(c),status=row.querySelector('.ledger-row-status');
 const payload=Object.fromEntries([...row.querySelectorAll('[data-field]')].map(input=>[input.dataset.field,input.value]));
 const config=customerConfig(c);payload.issuer=config.issuer==='未設定開票公司'?'':config.issuer;payload.paymentMethod=config.method;
 button.disabled=true;status.textContent='儲存中…';
 try{
  let saved;
  await fs.runTransaction(db,async tx=>{
   const ref=fs.doc(db,'statement_cases',id),snap=await tx.get(ref);
   if(!snap.exists())throw Error('帳單不存在');
   saved=applyLedger({id,...snap.data()},l.version,'collection',payload,new Date().toISOString());
   tx.set(ref,saved);
  });
  cases=cases.map(item=>item.id===id?saved:item);row.classList.toggle('ledger-paid',paymentRegistered(saved));status.textContent='已儲存';renderSummary();
 }catch(error){status.textContent=error.message||'儲存失敗，請重試';}
 finally{button.disabled=false;}
}
async function reload(){
 if(localOnly){
  const token=++sequence;available=false;$('uninvoiced').textContent='—';$('unpaid').textContent='—';$('list').textContent='讀取中…';
  try{
   cases=(await localRepo.list()).filter(c=>!c.cloudPending);
   if(token!==sequence)return;
   available=true;
   $('message').textContent='本機檢查模式：不讀寫正式貨款資料。';
   render();
  }catch(e){if(token===sequence){$('message').textContent=e.message;$('list').textContent='讀取未完成，請重試。';}}
  return;
 }
 const token=++sequence;available=false;$('uninvoiced').textContent='—';$('unpaid').textContent='—';$('list').textContent='讀取中…';$('message').textContent='';
 try{
 try{clientSheetRows=await loadClientRows();}catch{clientSheetRows=null;}
 const result=await timeout(repo.list({skipFlush:true,month:$('month').value,keyword:$('search').value.trim(),customerNames:PAYMENT_CONFIG.map(row=>row.name)}));
 if(token!==sequence)return;
 if(result.fromCache||result.cloudError)throw Error('雲端讀取未完成，暫不判定開票，請重新整理。');cases=result.cases.filter(c=>!c.cloudPending);available=true;
 $('message').textContent='只列出已登記寄送的對帳單；重寄後沿用同一筆貨款更新金額。'+(Array.isArray(clientSheetRows)?'':' 客戶資料表沒有讀到，開票公司暫時無法確認。')+(result.cases.some(c=>c.cloudPending)?' 部分資料尚未同步，暫不提供這些帳單的貨款操作。':'');render();
 }catch(e){if(token===sequence){$('message').textContent=e.message;$('list').textContent='讀取未完成，請重試。';}}
}
let selected=null,action='';
function callableMessage(error){
 return String(error?.message||error||'電子發票沒有完成。').replace(/^FirebaseError:\s*/i,'');
}
function setSave(label,disabled=false){
 $('save').textContent=label;
 $('save').disabled=!!disabled;
}
function electronicBlocked(){
 if(action!=='invoice'||!selected)return false;
 try{if(invoiceDetails(selected).method!=='electronic')return false;}
 catch{return false;}
 return !!missingTaxIdMessage(ledger(selected)?.snapshot?.profile);
}
async function staffCallable(name){
 if(localOnly)throw Error('本機檢查模式不能開立發票。請開正式貨款登記。');
 const auth=getAuth(app);
 if(!auth.currentUser){
  const provider=new GoogleAuthProvider();
  provider.setCustomParameters({prompt:'select_account'});
  await signInWithPopup(auth,provider);
 }
 return httpsCallable(getFunctions(app,'asia-east1'),name);
}
const FINANCE_MASTER_URL='https://script.google.com/macros/s/AKfycbxkUiqCGa85QiI8P91p4DEnd6exOuQ4VnBt4r-hrrQHImE-3Bg0KO3yVR3_EbG5yHovtA/exec';
let clientRowsPromise=null;
function loadClientRows(){
 if(!clientRowsPromise){
  clientRowsPromise=fetch(`${FINANCE_MASTER_URL}?action=getFinanceMasterData`,{cache:'no-store'})
   .then(async response=>{if(!response.ok)throw Error('客戶資料表沒有讀到');return response.json();})
   .then(body=>Array.isArray(body?.clients)?body.clients:[])
   .catch(error=>{clientRowsPromise=null;throw error;});
 }
 return clientRowsPromise;
}
async function invoiceItemPreview(customerKey,snapshot){
 const auto=defaultItemDescription(snapshot?.startDate,snapshot?.endDate);
 try{
  const rows=await Promise.race([loadClientRows(),new Promise((_,reject)=>setTimeout(()=>reject(Error('客戶資料表讀取逾時')),8000))]);
  return resolveItemDescription({...snapshot,customerKey:snapshot?.customerKey||customerKey},rows,clientProfileAliases(customerKey));
 }catch{return {text:auto,error:'客戶資料表沒有讀到，無法確認品項說明。請稍後再試。'};}
}
async function open(id,type){
 selected=cases.find(c=>c.id===id);action=type;const l=ledger(selected);
 setSave('儲存');
 let details;
 if(type==='invoice'||type==='registerInvoice'){
  try{clientSheetRows=await loadClientRows();}catch(error){$('message').textContent='客戶資料表沒有讀到，無法確認開票公司。請稍後再試。';return;}
  try{details=invoiceDetails(selected);}
  catch(error){$('message').textContent=error.message;return;}
 }
 if(type==='voidInvoice'){
  $('title').textContent='登記已作廢的發票';$('error').textContent='';
  $('fields').innerHTML=`<p>${esc(selected.customerKey)} · 原發票：<strong>${esc(l.invoice?.number||selected.invoiceNumber)}</strong></p><p>已開立的發票不能改日期。汎宇不接受直接改日期，要先在汎宇網站作廢，再回來重開。此處只登記作廢結果，不會向汎宇送出作廢。</p><label>再次輸入原發票號碼<input name="number" required maxlength="10" placeholder="原發票號碼"></label><label>實際作廢日期<input name="date" type="date" required value="${today}"></label><label>作廢原因<input name="reason" required maxlength="300"></label><label><input name="confirmed" value="yes" type="checkbox" required> 我已完成這張實際發票的作廢</label><p>保留舊發票紀錄。若有新版帳單，完成後可回送件中心重寄，再登記新發票。</p>`;
  $('dialog').showModal();return;
 }
 if(type==='registerInvoice'){
  if(details.method!=='electronic'){$('message').textContent='這家是手開發票，請按「開立發票」登記手寫號碼。';return;}
  const profile=l.snapshot.profile||{};
  const item=await invoiceItemPreview(selected.customerKey,l.snapshot);
  const draft=selected.invoiceDraft?.version===l.version?'<p class="ledger-invoice-failure">⚠️ 這一版之前向汎宇開立時沒有確認結果。請先在汎宇網站查詢是否已經開出，已開出就登記那一張的號碼，不要再開一張。</p>':'';
  $('title').textContent='登記汎宇網站開立的發票';$('error').textContent='';
  $('fields').innerHTML=`<p>開票公司：<strong>${esc(details.issuer)}</strong> · 類型：<strong>電子發票</strong>（在汎宇網站自行開立）</p>
   <p>請先到汎宇網站用下面的內容開立 B2B 電子發票，再回來登記號碼。這裡只記錄號碼，<strong>不會</strong>再向汎宇開立。</p>${draft}
   <p>發票抬頭：<strong>${esc(profile.name||'')}</strong><br>統編：<strong>${esc(String(profile.taxId||'').replace(/\D/g,''))}</strong><br>品項：<strong>${esc(item.text||'')}</strong><br>
   未稅：<strong>${amountText(l.snapshot.totals.afterRebate)}</strong> · 稅金：<strong>${amountText(l.snapshot.totals.tax)}</strong> · 含稅：<strong>${amountText(l.amount)}</strong></p>
   <input name="method" type="hidden" value="electronic">
   <label>發票號碼<input name="number" required maxlength="10" placeholder="例如 AB12345678" autocomplete="off"></label>
   <label>汎宇網站上的發票日期<input name="date" type="date" required value="${today}" max="${today}"></label>
   <label><input name="confirmed" value="yes" type="checkbox" required> 我已在汎宇網站開立這張發票，號碼、日期與金額都核對過</label>`;
  setSave('登記發票號碼');
  $('dialog').showModal();
  return;
 }
 if(type==='invoice'&&details.method==='electronic'){
  const taxError=missingTaxIdMessage(l.snapshot?.profile);
  const taxId=String(l.snapshot.profile?.taxId||'').replace(/\D/g,'');
  const item=await invoiceItemPreview(selected.customerKey,l.snapshot);
  const itemError=taxError?'':item.error;
  $('title').textContent='確認開立發票';
  $('error').textContent=taxError||itemError;
  $('fields').innerHTML=`<p>開票公司：${esc(details.issuer)} · 類型：<strong>${esc(details.label)}</strong>（自動帶入）</p><input name="method" type="hidden" value="electronic"><p>請核對下面的內容。按下「確認開立」才會向汎宇開立 B2B 電子發票。結帳與寄出都不會自動開立。已開立的發票不能改日期，要先在汎宇作廢再重開。</p><p>發票抬頭：<strong>${esc(l.snapshot.profile?.name||'')}</strong><br>統編：<strong>${esc(taxId||'沒有統編')}</strong></p><p>通知信箱看客戶資料表的「電子信箱」。多個用分號分開，最多 3 個。有填，才請汎宇寄開立通知；空白就不會寄。</p><p>未稅 ${esc(amountText(l.snapshot.totals.afterRebate))} · 稅金 ${esc(amountText(l.snapshot.totals.tax))} · 含稅 <strong>${esc(amountText(l.amount))}</strong></p><p>品項說明：<strong>${esc(item.text)}</strong></p><p>品項說明讀客戶資料表的「發票品項」。沒有這欄或空白，就用「布品洗滌費」加這期日期。這裡不能改。仍只開一列，金額不變。</p><p>發票日期為按下確認開立當天</p>${taxError||itemError?'':`<label><input name="confirmed" value="yes" type="checkbox" required> 我已核對抬頭、統編、品項與金額，確認開立</label>`}`;
  setSave('確認開立',!!(taxError||itemError));
  $('dialog').showModal();
  return;
 }
 if(type==='invoice'&&details.method==='manual'){
  const item=await invoiceItemPreview(selected.customerKey,l.snapshot);
  const profile=l.snapshot.profile||{};
  $('title').textContent='手開發票';$('error').textContent='';
  $('fields').innerHTML=`<p>開票公司：<strong>${esc(details.companyLabel)}</strong> · 類型：<strong>手開發票</strong></p><p>這張只供照抄三聯式紙本發票，不會向汎宇開立。請核對抬頭、統編、品項與金額，寫到紙本並蓋發票章，再登記手寫的發票號碼。</p><input name="method" type="hidden" value="manual"><div id="ledger-reference"></div><label>發票日期<input name="date" type="date" required value="${today}"></label><label>發票號碼<input name="number" required pattern="[A-Za-z]{2}[0-9]{8}" maxlength="10" placeholder="AB12345678"></label><label><input type="checkbox" required> 已照三聯式開立並核對發票金額</label>`;
  setSave('登記發票號碼');
  const form=$('form'),update=()=>{$('reference').innerHTML=manualReferenceHtml({buyer:profile.name,taxId:profile.taxId,address:profile.address,date:form.elements.date.value||today,item:item.text,net:l.snapshot.totals.afterRebate,tax:l.snapshot.totals.tax,total:l.amount,version:l.version,issuer:details.companyLabel},form.elements.number.value);};
  form.elements.date.onchange=update;form.elements.number.oninput=update;update();
  $('dialog').showModal();
  return;
 }
 $('title').textContent='確認收到飯店通知';$('error').textContent='';
 $('fields').innerHTML=`<p>${esc(selected.customerName||selected.customerKey)} · V${l.version} · ${formatCardAmount(l.amount)}</p><label><input type="checkbox" required> 我已收到飯店確認這一版對帳單的通知</label>`;
 $('dialog').showModal();
}
$('cancel').onclick=()=>{if(!loading)$('dialog').close();};
$('form').onsubmit=async e=>{e.preventDefault();if(loading)return;loading=true;$('save').disabled=true;$('error').textContent='';const l=ledger(selected),payload=Object.fromEntries(new FormData(e.target));try{
 if(action==='invoice'&&invoiceDetails(selected).method==='electronic'){
  if(localOnly)throw Error('本機檢查模式不能開立發票。請開正式貨款登記。');
  const taxError=missingTaxIdMessage(l.snapshot?.profile);
  if(taxError)throw Error(taxError);
  if(payload.confirmed!=='yes')throw Error('請先核對後再確認開立。');
  const call=await staffCallable('issueStatementInvoice');
  const data=(await call({caseId:selected.id,version:l.version})).data||{};
  $('dialog').close();
  const mailed=data.notifyEmail?`已開立發票 ${data.invoiceNumber}，已請汎宇寄開立通知到 ${data.notifyEmail}。`:`已開立發票 ${data.invoiceNumber}。客戶資料表沒有電子信箱，沒有寄通知。`;
  const adjusted=data.invoiceDate&&data.invoiceDate!==today?`汎宇登錄的發票日期是 ${data.invoiceDate}，不是今天。`:'';
  alert(data.already?`這一版已經開過，發票號碼 ${data.invoiceNumber}。沒有再向汎宇送一次。`:mailed+adjusted);
  window.parent.postMessage({type:'baiqi-ledger-updated'},location.origin);
  await reload();
  return;
 }
 if(localOnly)throw Error('本機檢查模式不讀寫正式貨款資料。');
 if(action==='invoice')payload.method=invoiceDetails(selected).method;
 if(action==='registerInvoice'){
  if(invoiceDetails(selected).method!=='electronic')throw Error('這家是手開發票，請按「開立發票」登記。');
  if(payload.confirmed!=='yes')throw Error('請先確認已在汎宇網站開立。');
  if(payload.date>today)throw Error('發票日期不能晚於今天。');
  payload.method='electronic';payload.source='website';
 }
 const ledgerAction=action==='registerInvoice'?'invoice':action;
 if(action==='voidInvoice')payload.latestVersion=selected.latestVersion;
 await fs.runTransaction(db,async tx=>{const ref=fs.doc(db,'statement_cases',selected.id),snap=await tx.get(ref);if(!snap.exists())throw Error('帳單不存在');const updated=applyLedger({id:selected.id,...snap.data()},l.version,ledgerAction,payload,new Date().toISOString());tx.set(ref,updated);});
 $('dialog').close();window.parent.postMessage({type:'baiqi-ledger-updated'},location.origin);await reload();
 }catch(err){$('error').textContent=callableMessage(err);if(action==='invoice'){try{await reload();}catch{/* 對話框仍留著失敗原因 */}}}finally{loading=false;$('save').disabled=electronicBlocked();}};
$('einvoice-test').onclick=async()=>{
 const button=$('einvoice-test');button.disabled=true;
 try{
  const call=await staffCallable('testEInvoiceConnection');
  const data=(await call({})).data||{};
  alert(data.ok?`電子發票連線成功。${data.message||''} ${data.time||''}`.trim():'電子發票連線失敗。');
 }catch(error){alert(callableMessage(error));}
 finally{button.disabled=false;}
};
function exportLedger(){
 if(!available)return;
 const rows=listedRows();
 if(!rows.length){$('message').textContent='此條件沒有可匯出的紀錄。';return;}
 const filter=$('filter').value,month=$('month').value;
 const XLSX=globalThis.XLSX;
 if(!XLSX?.writeFile){$('message').textContent='Excel 元件尚未載入，請重新整理後再匯出。';return;}
 const records=rows.map(r=>{
  const l=ledger(r.c),v=r.c.collectionRecord||{},amount=v.receivedAmount;
  const received=amount===''||amount==null?'':Number(amount);
  return {
   settlement:settlementLabel(r.c),customer:r.name||'',title:l.snapshot.profile?.name||r.config.title||r.c.customerName||'',issuer:r.config.issuer||'',
   invoiceState:r.invoice,invoiceNumber:l.invoice?.number||r.c.invoiceNumber||'',payment:r.config.method==='transfer'?'匯款':r.config.method==='cheque'?'支票':'未設定',
   net:Number(l.snapshot.totals.afterRebate)||0,tax:Number(l.snapshot.totals.tax)||0,gross:Number(l.amount)||0,
   receivedDate:v.receivedDate||'',receivedAmount:Number.isFinite(received)?received:'',dueDate:v.dueDate||'',
   chequeNumber:v.chequeNumber||'',bank:v.bank||'',branch:v.branch||'',remark:v.remark||'',
  };
 });
 const label=filter||'全部';
 const stamp=String(month||'').replace('-','')||'月份';
 XLSX.writeFile(buildLedgerWorkbook(XLSX,records),`貨款登記_${stamp}_${label}.xlsx`);
}
let searchTimer;$('search').oninput=event=>{if(event.isComposing)return;clearTimeout(searchTimer);searchTimer=setTimeout(reload,450);};$('filter').onchange=render;$('month').onchange=reload;$('refresh').onclick=reload;$('export').onclick=exportLedger;
window.addEventListener('message',e=>{if(e.origin===location.origin&&['baiqi-refresh-statements','baiqi-ledger-updated'].includes(e.data?.type))reload();});
window.addEventListener('baiqi-sent-registered',reload);
reload();

