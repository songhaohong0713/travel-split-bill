const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
function page(api,wx={}){let definition;const m={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/ledger-view.js'),'utf8'),{module:m,wx,Date,Promise,require(n){return require('../services/'+n)}});vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages/trip-detail/index.js'),'utf8'),{Page(d){definition=d},require(n){return n.includes('ledger-view')?m.exports:n.includes('member-labels')?require('../services/member-labels'):n.includes('payment-status')?require('../services/payment-status'):n.includes('money')?require('../services/money'):n.includes('offline-trips')?{cacheLedger(){},isLocalTrip(){return false}}:api},wx:{showToast(){},...wx},Date,Promise});return {...definition,data:JSON.parse(JSON.stringify(definition.data)),setData(c){Object.assign(this.data,c)}}}
function api(){return {listTrips:async()=>[{id:'t',name:'东京',default_currency:'CNY',member_count:1,is_owner:true}],listTripMembers:async()=>[{id:'a',is_current:true}],listExpenses:async()=>[],getLedger:async()=>({members:['a'],days:[],summary:[],payments:[]}),createTripInvite:async()=>({token:'secure-token'})}}
test('new trip automatically opens skippable invite; native share preserves server token',async()=>{const p=page(api());await p.onLoad({tripId:'t',inviteGuide:'1'});assert.equal(p.data.inviteOpen,true);assert.match(p.onShareAppMessage().path,/trip-invite\/index\?token=secure-token/);p.closeInvite();assert.equal(p.data.inviteOpen,false)})
test('trip refresh uses day cards; two or more pending dates enable merge count',async()=>{const a=api();a.getLedger=async()=>({members:['a','b'],summary:[{currency:'CNY',amount:'30',to_participant_id:'a'}],payments:[],days:['2026-10-24','2026-10-25'].map(date=>({date,status:'pending',count:1,pending:[]}))});const p=page(a);await p.onLoad({tripId:'t'});assert.equal(p.data.days.length,2);assert.equal(p.data.pendingDays,2);assert.equal(p.data.summary[0].direction,'同行人待付你')})
test('invited member cannot generate invite',async()=>{const a=api();a.listTrips=async()=>[{id:'t',name:'东京',is_owner:false,member_count:2}];let calls=0;a.createTripInvite=async()=>{calls++};const p=page(a);await p.onLoad({tripId:'t',inviteGuide:'1'});await p.prepareInvite();assert.equal(calls,0)})

test('the invite entry stays until the trip is full at six; the automatic guide is only for a trip of one',async()=>{
  const pageDir=path.join(__dirname,'../pages/trip-detail')
  assert.match(fs.readFileSync(path.join(pageDir,'index.wxml'),'utf8'),/isOwner && memberCount < 6/)
  assert.match(fs.readFileSync(path.join(__dirname,'../services/ledger-view.js'),'utf8'),/我和/)
  const a=api()
  a.listTrips=async()=>[{id:'t',name:'东京',is_owner:true,member_count:2,default_currency:'CNY'}]
  a.listTripMembers=async()=>[{id:'a',is_current:true},{id:'b',is_current:false}]
  a.getLedger=async()=>({members:['a','b'],days:[],summary:[],payments:[]})
  let calls=0
  a.createTripInvite=async()=>{calls++;return {token:'x'}}
  const p=page(a)
  await p.onLoad({tripId:'t',inviteGuide:'1'})
  assert.equal(p.data.inviteOpen,false)
  assert.equal(p.data.memberCount,2)
  assert.match(p.data.subtitle,/我、同行人/)
  await p.prepareInvite()
  assert.equal(calls,1)
  a.listTripMembers=async()=>['a','b','c','d','e','f'].map((id,i)=>({id,is_current:i===0}))
  await p.reload()
  p.setData({inviteOpen:false})
  await p.prepareInvite()
  assert.equal(calls,1)
})

test('skipping invite stays skipped on the next visit',async()=>{
 const saved={};const wx={getStorageSync:k=>saved[k],setStorageSync:(k,v)=>saved[k]=v};
 const first=page(api(),wx);await first.onLoad({tripId:'t',inviteGuide:'1'});first.closeInvite();
 const second=page(api(),wx);await second.onLoad({tripId:'t',inviteGuide:'1'});assert.equal(second.data.inviteOpen,false);
});

test('settings save ignores double taps and blocks deletion while saving',async()=>{
 const a=api();let release,writes=0; a.updateTripNickname=()=>{writes++;return new Promise(resolve=>release=resolve)};a.updateTripDates=async()=>{};
 const p=page(a);p.setData({nickname:'小周',isOwner:true,draftName:'东京',name:'东京',tripId:'t'});
 const first=p.saveManage();await p.saveManage();await p.deleteManagedTrip();assert.equal(p.data.managing,true);assert.equal(writes,1);release();await first;assert.equal(p.data.managing,false);
});

test('settings save gives success feedback only after requests complete',async()=>{
 const a=api(),messages=[];a.updateTripNickname=async()=>{};a.updateTripDates=async()=>{};const p=page(a,{showToast:o=>messages.push(o.title)});p.setData({nickname:'驴',isOwner:true,draftName:'东京',name:'东京',tripId:'t'});await p.saveManage();assert.ok(messages.includes('已保存设置'));assert.equal(p.data.managing,false);
});

test('trip hero distinguishes recording, empty and unavailable summaries',async()=>{
 const a=api(),p=page(a);await p.onLoad({tripId:'t'});assert.equal(p.data.heroState,'empty');
 a.listExpenses=async()=>[{id:'r',occurred_at:'2026-10-28',payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}}];
 a.getLedger=async()=>({days:[{date:'2026-10-28',status:'recording',count:1,pending:[]}],payments:[],summary:[],members:['a']});await p.reload();assert.equal(p.data.heroState,'recording');
 a.getLedger=async()=>({days:[],payments:[],summary:[],compatibilityError:'服务版本不匹配'});await p.reload();assert.equal(p.data.heroState,'unavailable');assert.equal(p.data.hasSummary,false);
});

test('legacy trips show Beijing time and settings close asks before discarding edits',async()=>{
 const a=api();a.listTrips=async()=>[{id:'t',name:'东京',default_currency:'CNY',member_count:2,is_owner:false,timezone_offset_minutes:null,settlement_cadence:'daily'}];
 a.listTripMembers=async()=>[{id:'a',is_current:true,nickname:'鸡'},{id:'b',is_owner:true,nickname:'驴'}];
 const shown=[];const p=page(a,{showModal:o=>{shown.push(o);o.success({confirm:false})}});
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.timezoneLabel,'北京时间（UTC+8）');
 p.menu();p.onNickname({detail:{value:'小鸡'}});await p.closeManage();
 assert.equal(p.data.manageOpen,true);assert.equal(shown[0].title,'有未保存的修改');assert.match(shown[0].content,/名称、日期、结清节奏或昵称/);
 p.setData({nickname:'鸡'});await p.closeManage();assert.equal(p.data.manageOpen,false);
});

function finishedTripApi(payments,members=[{id:'a',is_current:true},{id:'b'},{id:'c'}]){
 const a=api();
 a.listTrips=async()=>[{id:'t',name:'深圳',default_currency:'CNY',member_count:members.length,is_owner:true,start_date:'2026-11-05',end_date:'2026-11-09',settlement_cadence:'daily'}];
 a.listTripMembers=async()=>members;
 a.listExpenses=async()=>[{id:'r',occurred_at:'2026-11-08',payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}}];
 a.getLedger=async()=>({members:members.map(m=>m.id),days:[{date:'2026-11-08',status:'settled',count:1,pending:[]},{date:'2026-11-07',status:'settled',count:1,pending:[]}],summary:[],payments});
 return a;
}
test('finished settled trips show only what the viewer paid',async()=>{
 const p=page(finishedTripApi([{currency:'CNY',amount:'580.00',from_participant_id:'a',to_participant_id:'b',allocations:[{date:'2026-11-08',amount:'580.00'}]},{currency:'CNY',amount:'90.00',from_participant_id:'b',to_participant_id:'c',allocations:[{date:'2026-11-07',amount:'90.00'}]}]));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'都结清了');assert.equal(p.data.heroSubtitle,'你已付 ¥580.00');
});
test('finished settled trips show only what the viewer received',async()=>{
 const p=page(finishedTripApi([{currency:'CNY',amount:'120.00',from_participant_id:'b',to_participant_id:'a',allocations:[{date:'2026-11-08',amount:'120.00'}]},{currency:'CNY',amount:'90.00',from_participant_id:'b',to_participant_id:'c',allocations:[{date:'2026-11-07',amount:'90.00'}]}]));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'都结清了');assert.equal(p.data.heroSubtitle,'你已收 ¥120.00');
});
test('finished settled trips show paid and received without netting',async()=>{
 const p=page(finishedTripApi([{currency:'CNY',amount:'580.00',from_participant_id:'a',to_participant_id:'b',allocations:[{date:'2026-11-08',amount:'580.00'}]},{currency:'CNY',amount:'120.00',from_participant_id:'c',to_participant_id:'a',allocations:[{date:'2026-11-07',amount:'120.00'}]}]));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'都结清了');assert.equal(p.data.heroSubtitle,'你已付 ¥580.00 · 已收 ¥120.00');
});
test('finished settled trips say the viewer had no transfers',async()=>{
 const p=page(finishedTripApi([{currency:'CNY',amount:'90.00',from_participant_id:'b',to_participant_id:'c',allocations:[{date:'2026-11-07',amount:'90.00'}]}]));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'都结清了');assert.equal(p.data.heroSubtitle,'你在这段旅行不用转账');
});

function isoDay(offset){const d=new Date();d.setDate(d.getDate()+offset);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function ongoingTripApi({cadence='daily',days,records}){
 const a=api();
 const today=isoDay(0),start=isoDay(-2),end=isoDay(2);
 a.listTrips=async()=>[{id:'t',name:'深圳',default_currency:'CNY',member_count:2,is_owner:true,start_date:start,end_date:end,settlement_cadence:cadence}];
 a.listTripMembers=async()=>[{id:'a',is_current:true},{id:'b'}];
 a.listExpenses=async()=>records;
 a.getLedger=async()=>({members:['a','b'],days,summary:[],payments:[]});
 return a;
}
test('daily recording trip with earlier settled days says earlier days are settled',async()=>{
 const today=isoDay(0),yesterday=isoDay(-1);
 const p=page(ongoingTripApi({days:[{date:today,status:'recording',count:1,pending:[]},{date:yesterday,status:'settled',count:1,pending:[]}],records:[{id:'r1',occurred_at:yesterday,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}},{id:'r2',occurred_at:today,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'8'}}]}]}}]}));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'之前的都结清了');assert.notEqual(p.data.heroTitle,'都结清了');assert.equal(p.data.heroSubtitle,'今天的账明天可以结清');
});
test('whole-trip settlement still recording shows 记录中 until the trip ends',async()=>{
 const today=isoDay(0);
 const p=page(ongoingTripApi({cadence:'trip',days:[{date:today,status:'recording',count:1,pending:[]}],records:[{id:'r',occurred_at:today,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}}]}));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'记录中');assert.equal(p.data.heroSubtitle,'旅行结束后一起结清');
});
test('a trip with only today spending is not labeled settled',async()=>{
 const today=isoDay(0);
 const p=page(ongoingTripApi({days:[{date:today,status:'recording',count:1,pending:[]}],records:[{id:'r',occurred_at:today,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}}]}));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'记录中');assert.notEqual(p.data.heroTitle,'之前的都结清了');assert.notEqual(p.data.heroTitle,'都结清了');
});
test('recording day later than the phone date still uses ledger status',async()=>{
 const tomorrow=isoDay(1),yesterday=isoDay(-1);
 const p=page(ongoingTripApi({days:[{date:tomorrow,status:'recording',count:1,pending:[]},{date:yesterday,status:'settled',count:1,pending:[]}],records:[{id:'r1',occurred_at:yesterday,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'10'}}]}]}},{id:'r2',occurred_at:tomorrow,payload:{settlement_currency:'CNY',expenses:[{payer_id:'a',items:[{amount:{currency:'CNY',amount:'8'}}]}]}}]}));
 await p.onLoad({tripId:'t'});
 assert.equal(p.data.heroTitle,'之前的都结清了');assert.notEqual(p.data.heroTitle,'都结清了');assert.match(p.data.heroSubtitle,/可以结清$/);assert.doesNotMatch(p.data.heroSubtitle,/今天的账/);
});

test('create page and settings sheet drop the old invite card and extra hints',()=>{
 const create=fs.readFileSync(path.join(__dirname,'../pages/trip-create/index.wxml'),'utf8');
 assert.doesNotMatch(create,/invite-hint|创建并邀请同行人|创建后可在旅行设置里修改/);
 assert.match(create,/创建旅行/);assert.match(create,/稍后|名称之外都可以稍后再改/);
 const detail=fs.readFileSync(path.join(__dirname,'../pages/trip-detail/index.wxml'),'utf8');
 assert.match(detail,/sheet-handle/);assert.match(detail,/sheet-close/);assert.match(detail,/bindscroll="onSheetScroll"/);
 assert.match(detail,/创建者可改/);assert.match(detail,/结算币种 \{\{currency\}\} · 时区 \{\{timezoneLabel\}\}/);
 assert.doesNotMatch(detail,/不含今天|待创建者补设|只有创建者可以修改|添加和删除立即生效/);
 assert.match(detail,/dayCount.*天.*expenseCount.*笔/);
 const home=fs.readFileSync(path.join(__dirname,'../pages/trips/index.wxss'),'utf8');
 assert.match(home,/padding-bottom:calc\(280rpx/);
 const bill=fs.readFileSync(path.join(__dirname,'../pages/day-bill/index.wxml'),'utf8');
 assert.match(bill,/其他人之间/);assert.doesNotMatch(bill,/只看与我有关|hiddenMineCount/);
 assert.doesNotMatch(bill,/这段旅行还没有设置时区/);
});

 test('only an owner can set a legacy trip timezone and cancellation does not write',async()=>{
 const a=api();let writes=0;a.setTripTimezone=async()=>writes++;let allow=false;
 const p=page(a,{showModal:o=>o.success({confirm:allow})});p.reload=async()=>{};p.setData({tripId:'t',isOwner:false,timezoneNeedsSetup:true});
 await p.setTimezone({detail:{value:0}});assert.equal(writes,0);
 p.data.isOwner=true;await p.setTimezone({detail:{value:0}});assert.equal(writes,0);
 allow=true;await p.setTimezone({detail:{value:0}});assert.equal(writes,1);
 p.data.timezoneNeedsSetup=false;await p.setTimezone({detail:{value:0}});assert.equal(writes,1);
 });
