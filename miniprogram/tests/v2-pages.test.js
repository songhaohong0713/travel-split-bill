const test=require('node:test');
const assert=require('node:assert/strict');
const ui=require('../services/ledger-view');
test('v2 cards use explicit dates and invite/settled states',()=>{
 const invite=ui.tripCard({id:'t',name:'东京',member_count:1},{latest_expense_date:ui.today()});
 assert.equal(invite.ongoing,false);assert.equal(invite.state,'invite');assert.equal(invite.avatar,'东');
 assert.equal(ui.tripCard({name:'京都',member_count:2},{}).state,'empty');
});
test('v2 sorting preserves invite trips when settled trips hidden',()=>{
 const cards=[ui.tripCard({id:'a',name:'a',member_count:2},{day_count:1}),ui.tripCard({id:'b',name:'b',member_count:1},{})];
 assert.deepEqual(ui.sortTrips(cards,'date',true).map(x=>x.id),['b']);
});
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
function loadPage(name,api,wxOverrides={}){
 let page;const calls=[];
 const offline={listCachedTrips:()=>[],rememberTrips(){},cacheLedger(){}};
 const wx={getStorageSync(){},setStorageSync(){},showToast(){},showModal(o){o.success({confirm:true})},setClipboardData(o){calls.push(o.data)},...wxOverrides};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages',name,'index.js'),'utf8'),{Page(p){page=p},require(n){if(n.endsWith('/ledger-view')){const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/ledger-view.js'),'utf8'),{module,wx,require(r){return r==='./api'?api:require(path.join(__dirname,'../services',r))},Date,Promise});return module.exports}if(n.endsWith('/api'))return api;if(n.endsWith('/offline-trips'))return offline;return require(path.join(__dirname,'../pages',name,n))},wx,Date,Promise});
 return {...page,data:structuredClone(page.data),setData(v){Object.assign(this.data,v)},calls};
}

test('bill opened by trip ID resolves its name and retains heading during refresh',async()=>{
 let finish;
 const api={listTrips:async()=>[{id:'t',name:'札幌旅行'}],getLedger:async()=>({days:[{date:'2026-10-29',status:'pending',pending:[],groups:[]}],payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend'}]};
 const p=loadPage('day-bill',api);await p.onLoad({tripId:'t',date:'2026-10-29'});assert.equal(p.data.name,'札幌旅行');assert.equal(p.data.loadedView,true);
 api.getLedger=()=>new Promise(r=>finish=r);const reload=p.reload();assert.equal(p.data.loading,true);assert.equal(p.data.loadedView,true);assert.equal(p.data.name,'札幌旅行');
 finish({days:[],payments:[]});await reload;assert.equal(p.data.error,'');
});

test('combined scope is deduplicated and ascending on every entry path',async()=>{
 let dates;
 const p=loadPage('day-bill',{getLedger:async()=>({days:['2026-10-29','2026-10-28'].map(date=>({date,status:'pending',pending:[],groups:[]})),payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend'}],previewPayment:async(t,scope)=>{dates=scope;return {dates:scope,groups:[]}}});
 await p.onLoad({tripId:'t',dates:encodeURIComponent('2026-10-29,2026-10-28,2026-10-29')});assert.deepEqual(Array.from(dates),['2026-10-28','2026-10-29']);assert.match(p.data.scopeMessage,/10月28日.*10月29日/);
 await p.onLoad({tripId:'t'});assert.deepEqual(Array.from(dates),['2026-10-28','2026-10-29']);
});

test('partial combined history displays only the selected allocation',()=>{
 const payment={currency:'CNY',amount:'30.00',from_participant_id:'b',to_participant_id:'a',allocations:[{date:'2026-10-28',amount:'10.00'},{date:'2026-10-29',amount:'20.00'}]};
 const scope=ui.scopePayment(payment,['2026-10-28'],['a','b']);assert.equal(scope.amount,'10.00');assert.equal(scope.combined,true);assert.equal(scope.from_participant_id,'b');
});

test('missing name fetch failure preserves bill and can recover on retry',async()=>{
 let fail=true;
 const p=loadPage('day-bill',{listTrips:async()=>{if(fail)throw Error('offline');return [{id:'t',name:'重试恢复的旅行'}]},getLedger:async()=>({days:[],payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true}]});
 await p.onLoad({tripId:'t',date:'2026-10-29'});assert.equal(p.data.error,'');assert.equal(p.data.name,'旅行账本');fail=false;await p.reload();assert.equal(p.data.name,'重试恢复的旅行');
});

test('refreshing a bill blocks queued financial actions',async()=>{
 let calls=0;const p=loadPage('day-bill',{previewPayment:async()=>calls++,revokePayment:async()=>calls++});p.setData({loading:true,day:{status:'pending'},payments:[{id:'p'}]});await p.confirmPayment();await p.revoke({currentTarget:{dataset:{id:'p'}}});assert.equal(calls,0);
});

test('payer combined route decodes encoded dates before previewing',async()=>{
 const dates=['2026-09-29','2026-09-30'];let requested;
 const p=loadPage('day-bill',{getLedger:async()=>({members:['me','other'],days:dates.map(date=>({date,status:'pending',pending:[],groups:[]})),payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'other'}],previewPayment:async(t,d)=>{requested=d;if(!d.length)throw Error('请先手动结束当天记账');return {dates:d,groups:[{currency:'CNY',amount:'1793.75',from_participant_id:'me',to_participant_id:'other'}]}}});
 await p.onLoad({tripId:'t',dates:encodeURIComponent(dates.join(','))});assert.deepEqual(Array.from(requested),dates);assert.equal(p.data.error,'');assert.equal(p.data.canSettle,true);assert.match(p.data.paymentLabel,/我已付款/);
});
test('home no longer carries the totals card and filtering never triggers empty creation',async()=>{
 const p=loadPage('trips',{listTrips:async()=>[{id:'t',name:'东京',member_count:2}],ledgerSummary:async()=>({trips:[{id:'t',day_count:1}],groups:[{currency:'CNY',receivable:'320',payable:'80'}]})});
 await p.loadTrips();assert.equal(p.data.summaryGroups,undefined);
 p.applyPreferences('date',true);assert.equal(p.data.trips.length,0);assert.equal(p.data.emptyReady,false);
});
test('today cannot invoke payment; payer uses mark-paid and recipient confirms',async()=>{
 const actions=[];const group={currency:'CNY',amount:'20',from_participant_id:'me',to_participant_id:'other'};
 const api={previewPayment:async()=>({groups:[group],dates:['2026-10-26'],token:'tok'}),markPaid:async()=>actions.push('marked'),markPayment:async()=>actions.push('confirmed')};
 const p=loadPage('day-bill',api);p.reload=async()=>{};p.setData({loading:false,tripId:'t',date:'2026-10-26',current:'me',labels:{me:'我',other:'小周'},day:{status:'recording'}});await p.confirmPayment();assert.equal(actions.length,0);
 p.setData({day:{status:'pending'}});await p.confirmPayment();assert.deepEqual(actions,['marked']);p.setData({current:'other'});await p.confirmPayment();assert.deepEqual(actions,['marked','confirmed']);
});
test('the complete bill is copied from the transfer detail; the day bill keeps a stable share route',async()=>{
 const transfer={currency:'CNY',amount:'235.97',from_participant_id:'other',to_participant_id:'me'};
 const api={getLedger:async()=>({members:['me','other'],currency:'CNY',days:[{date:'2026-10-26',status:'pending',pending:[transfer],balances:[{currency:'CNY',participant_id:'me',amount:'235.97'},{currency:'CNY',participant_id:'other',amount:'-235.97'}],groups:[{currency:'CNY',paid_by_participant:{me:{amount:'471.94'}},responsibility_by_participant:{me:{amount:'235.97'},other:{amount:'235.97'}},net_by_participant:{me:{amount:'235.97'},other:{amount:'-235.97'}}}],carry_entries:[]}],payments:[],payer_marks:[]}),listExpenses:async()=>[1,2,3].map(n=>({id:'r'+n,occurred_at:'2026-10-26',payload:{settlement_currency:'CNY',expenses:[{payer_id:'me',items:[{amount:{currency:'JPY',amount:n===1?'9000':n===2?'900':'71'}}]}]}})),listTripMembers:async()=>[{id:'other',nickname:'小周'},{id:'me',nickname:'鸡',is_current:true}],listTrips:async()=>[{id:'abc',name:'东京'}],previewPayment:async()=>({dates:['2026-10-26'],token:'t',groups:[transfer]})};
 const p=loadPage('transfer',api);await p.onLoad({tripId:'abc',dates:'2026-10-26',from:'other',to:'me',currency:'CNY'});
 assert.equal(p.data.copyLabel,'复制账单，发给小周核对');p.copyBill();
 assert.match(p.calls[0],/东京 · 10月26日/);assert.match(p.calls[0],/小周 应付 鸡 ¥235.97/);assert.match(p.calls[0],/3 笔消费，共 9,971 JPY/);assert.match(p.calls[0],/我已付款/);assert.doesNotMatch(p.calls[0],/付给我|付给/);
 const bill=loadPage('day-bill',{});bill.setData({tripId:'abc',date:'2026-10-26',name:'东京',title:'10月26日'});assert.match(bill.onShareAppMessage().path,/tripId=abc&date=2026-10-26/);assert.equal(typeof bill.copyBill,'undefined');
});
test('day reload presents payer marking without settling and puts me first',async()=>{
 const transfer={currency:'CNY',amount:'20.00',from_participant_id:'me',to_participant_id:'other'};
 const p=loadPage('day-bill',{getLedger:async()=>({days:[{date:'2026-10-26',status:'pending',pending:[transfer],groups:[{currency:'CNY',paid_by_participant:{},responsibility_by_participant:{}}]}],payments:[],payer_marks:[{id:'mark',dates:['2026-10-26'],currency:'CNY',amount:'20.00',from_participant_id:'me',to_participant_id:'other',marked_by:'me',marked_at:'2026-10-26T10:00:00Z'}]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'other',nickname:'小周'},{id:'me',is_current:true}]});
 await p.onLoad({tripId:'t',date:'2026-10-26'});assert.equal(p.data.payerWaiting,true);assert.equal(p.data.day.status,'pending');assert.equal(p.data.groupRows[0].members[0].name,'我');assert.equal(p.data.statusLabel,'等小周确认');assert.match(p.data.payerWaitNote,/已标记付款/);
});
test('travel totals add individual conversion results and retain mixed currency originals',()=>{
 const record=(id,currency,amount,rate)=>({id,payload:{expenses:[{items:[{amount:{currency,amount}}],reference_rate:rate}]}});
 const totals=ui.expenseTotals([record('a','JPY','1280','0.04236'),record('b','JPY','2964','0.04236'),record('c','JPY','5727','0.04236')]);
 assert.equal(totals.original,'9,971 JPY');assert.equal(totals.settlement,'¥422.38');
});

test('incomplete accounting is never presented as settled or as a settlement date',()=>{
 const trip={name:'东京',member_count:2};
 assert.equal(ui.tripCard(trip,{day_count:2,incomplete:true}).state,'invalid');
 assert.equal(ui.tripCard(trip,{day_count:2,latest_expense_date:'2026-10-01'}).statusNote,'');
 assert.equal(ui.tripCard(trip,{day_count:2,settled_at:'2026-10-05T01:00:00Z'}).statusNote,'10/05 结清');
});

test('trip avatar strips date prefixes and undated solo trips never show zero days',()=>{
 assert.equal(ui.tripCard({name:'202610札幌',member_count:2},{day_count:2}).avatar,'札');
 assert.doesNotMatch(ui.tripCard({name:'新旅行',member_count:1},{}).subtitle,/0 天/);
 assert.equal(ui.tripCard({name:'账本',member_count:2},{_unverified:true}).statusText,'同步中');
});

test('cross-year date titles are explicit',()=>{
 assert.match(ui.dateTitle('2024-11-26','2026-10-28'),/2024年11月26日/);
 assert.doesNotMatch(ui.dateTitle('2026-10-04','2026-10-28'),/2026年/);
});

test('cancelling payment confirmation never starts submission loading',async()=>{
 let page,observedBusy,calls=0;
 const api={previewPayment:async()=>({dates:['2026-10-07'],token:'t',groups:[{currency:'CNY',amount:'10',from_participant_id:'friend',to_participant_id:'me'}]}),markPayment:async()=>calls++};
 page=loadPage('day-bill',api,{showModal(o){observedBusy=page.data.busy;o.success({confirm:false})}});page.reload=async()=>{};
 page.setData({loading:false,tripId:'t',date:'2026-10-07',current:'me',labels:{me:'我',friend:'小周'},day:{status:'pending'}});
 await page.confirmPayment();assert.equal(observedBusy,false);assert.equal(page.data.busy,false);assert.equal(page.data.confirming,false);assert.equal(calls,0);
});

test('settled combined scope keeps payment history and included dates',async()=>{
 const dates=['2026-10-06','2026-10-07'],payment={id:'p',created_by:'me',created_at:'2026-10-28T14:00:00Z',currency:'CNY',amount:'238.33',from_participant_id:'friend',to_participant_id:'me',allocations:[{date:dates[0],amount:'2.36'},{date:dates[1],amount:'235.97'}]};
 const p=loadPage('day-bill',{getLedger:async()=>({members:['friend','me'],days:dates.map(date=>({date,status:'settled',groups:[],pending:[]})),payments:[payment]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend',nickname:'小周'}],previewPayment:async()=>({dates,groups:[]})});
 await p.onLoad({tripId:'t',dates:dates.join(',')});assert.equal(p.data.transfers.length,1);assert.equal(p.data.transfers[0].amountText,'¥238.33');assert.equal(p.data.transfers[0].settled,true);assert.match(p.data.scopeMessage,/10月6日.*10月7日/);assert.equal(p.data.transferTitle,'收款');assert.equal(p.data.canSettle,false);
});

test('greeting uses current entry time rather than the cached page greeting',()=>{
 assert.equal(ui.greeting(new Date('2026-10-28T22:42:00')),'晚上好');assert.equal(ui.greeting(new Date('2026-10-28T12:00:00')),'中午好');
 const p=loadPage('trips',{});p.setData({greeting:'中午好',hasLoaded:false});p.onShow();assert.equal(p.data.greeting,ui.greeting());
});

test('revocation restores both home totals and the trip card balance',async()=>{
 let paid=true;const payment={id:'p',created_at:'2026-10-28T10:00:00Z',created_by:'me',currency:'CNY',amount:'30.00',from_participant_id:'friend',to_participant_id:'me',allocations:[{date:'2026-10-07',amount:'-30.00'}]},transfer={currency:'CNY',amount:'30.00',from_participant_id:'friend',to_participant_id:'me'};
 const api={listTrips:async()=>[{id:'t',name:'东京',member_count:2}],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend',nickname:'小周'}],listExpenses:async()=>[],getLedger:async()=>({members:['friend','me'],days:[{date:'2026-10-07',status:paid?'settled':'pending',groups:[],pending:paid?[]:[transfer]}],payments:[{...payment,...(!paid?{revoked_at:'now'}:{})}]}),revokePayment:async()=>{paid=false},ledgerSummary:async()=>({trips:[{id:'t',day_count:1,pending:paid?[]:[{...transfer,direction:'receivable'}]}],groups:[{currency:'CNY',receivable:paid?'0':'30',payable:'0'}]})};
 const day=loadPage('day-bill',api),home=loadPage('trips',api);await day.onLoad({tripId:'t',date:'2026-10-07'});await home.loadTrips();assert.equal(home.data.trips[0].state,'settled');
 await day.revoke({currentTarget:{dataset:{id:'p'}}});await home.loadTrips();assert.equal(day.data.day.status,'pending');assert.equal(home.data.trips[0].statusText,'¥30.00');
});

 test('member refresh changes names while avatar colors follow stable identity',async()=>{
 let nickname='小周';let reverse=false;const transfer=()=>({currency:'CNY',amount:'10',from_participant_id:reverse?'me':'friend',to_participant_id:reverse?'friend':'me'});
 const p=loadPage('day-bill',{getLedger:async()=>({members:['friend','me'],days:[{date:'2026-10-07',status:'pending',groups:[],pending:[transfer()]}],payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend',nickname}]});
 await p.onLoad({tripId:'t',date:'2026-10-07'});assert.equal(p.data.transfers[0].fromIsCurrent,false);assert.equal(p.data.transfers[0].toIsCurrent,true);assert.equal(p.data.transfers[0].fromAvatar,'小');
 assert.deepEqual([p.data.transfers[0].fromColor,p.data.transfers[0].toColor],[require('../services/multi-bill').colorForMember('friend'),'#2F5D4E']);
 nickname='同行新昵称';reverse=true;await p.onShow();assert.equal(p.data.transfers[0].to,'同行新昵称');assert.equal(p.data.transfers[0].fromIsCurrent,true);assert.equal(p.data.transfers[0].toIsCurrent,false);
 assert.deepEqual([p.data.transfers[0].fromColor,p.data.transfers[0].toColor],['#2F5D4E',require('../services/multi-bill').colorForMember('friend')]);
 });

 test('settled source bill exposes the destination of its changed balance',async()=>{
 const p=loadPage('day-bill',{getLedger:async()=>({currency:'CNY',members:['friend','me'],days:[{date:'2026-10-07',status:'settled',groups:[],pending:[]},{date:'2026-10-08',status:'pending',groups:[],pending:[],carry_entries:[{source_date:'2026-10-07',currency:'CNY',amount:'1.00'}]}],payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend',nickname:'小周'}]});
 await p.onLoad({tripId:'t',date:'2026-10-07'});assert.equal(p.data.carriedTo.length,1);assert.equal(p.data.carriedTo[0].date,'2026-10-08');assert.equal(p.data.carriedTo[0].amountText,'¥1.00');
 });

 test('combined share scope follows server normalization before matching payer marks',async()=>{
 const group={currency:'CNY',amount:'10',from_participant_id:'friend',to_participant_id:'me'};
 const p=loadPage('day-bill',{getLedger:async()=>({members:['friend','me'],days:[{date:'2026-10-06',status:'settled',groups:[],pending:[]},{date:'2026-10-07',status:'pending',groups:[],pending:[group]}],payments:[],payer_marks:[{...group,id:'mark',dates:['2026-10-07'],marked_by:'friend'}]}),listExpenses:async()=>[],listTripMembers:async()=>[{id:'me',is_current:true},{id:'friend'}],previewPayment:async()=>({dates:['2026-10-07'],groups:[group]})});
 await p.onLoad({tripId:'t',dates:'2026-10-06,2026-10-07'});assert.deepEqual(Array.from(p.data.scopeDates),['2026-10-07']);assert.equal(p.data.transfers[0].marked,true);assert.doesNotMatch(p.data.scopeMessage,/10月6日/);
 });

test('the trip happening now becomes the green card and leaves the list',async()=>{
 const today=ui.today(),start=new Date(Date.parse(today)-3*86400000).toISOString().slice(0,10),end=new Date(Date.parse(today)+1*86400000).toISOString().slice(0,10)
 const members=[{id:'me',is_current:true},{id:'lin',nickname:'小林'},{id:'zhou',nickname:'阿周'},{id:'mia',nickname:'Mia',is_placeholder:true}]
 const record=(id,day,amount)=>({id,occurred_at:day,payload:{expenses:[{payer_id:'me',settlement_currency:'CNY',items:[{item_id:'i',amount:{currency:'JPY',amount},allocation:{me:'1'}}]}]}})
 const api={listTrips:async()=>[{id:'s',name:'札幌 4 人行',member_count:4,default_currency:'CNY',start_date:start,end_date:end,settlement_cadence:'daily'},{id:'k',name:'京都',member_count:3,start_date:'2026-09-20',end_date:'2026-09-23'}],listTripMembers:async()=>members,listExpenses:async()=>[record('a',today,'4800'),record('b',today,'7680'),record('c',start,'100')],
  ledgerSummary:async()=>({trips:[{id:'s',day_count:2,has_recording:true,pending:[{currency:'CNY',amount:'486.00',direction:'receivable',from_participant_id:'lin',to_participant_id:'me'}]},{id:'k',day_count:3}],groups:[]})}
 const p=loadPage('trips',api);await p.loadTrips()
 assert.equal(p.data.featured.name,'札幌 4 人行')
 assert.equal(p.data.featured.dayPill,'第 4 天')
 assert.match(p.data.featured.info,/· 4 人 · 每天结$/)
 assert.deepEqual([...p.data.featured.avatars.map(a=>a.initial)],['我','小','阿','M'])
 assert.equal(p.data.featured.todayText,'2 笔 · 12,480 JPY')
 assert.deepEqual([p.data.featured.balanceLabel,p.data.featured.balanceText],['待收款','¥486.00'])
 assert.deepEqual([...p.data.trips.map(t=>t.id)],['k'])
})

test('tapping revoke twice opens one dialog and sends one request',async()=>{
 for(const name of ['day-bill','payments']){
  let revoked=0;const dialogs=[];
  const p=loadPage(name,{revokePayerMark:async()=>{revoked++},revokePayment:async()=>{revoked++}},{showModal:o=>dialogs.push(o)});
  p.reload=p.load=async()=>{};
  const tap=()=>p.revokeMark({currentTarget:{dataset:{id:'mark',index:0,key:'k'}}});
  p.rows=[{key:'k',tripId:'t',markId:'mark'}];
  const taps=[tap(),tap()];assert.equal(dialogs.length,1,name);
  dialogs[0].success({confirm:true});await Promise.all(taps);assert.equal(revoked,1,name);
  const again=tap();assert.equal(dialogs.length,2,name);dialogs[1].success({confirm:false});await again;assert.equal(revoked,1,name);
 }
});

test('tapping confirm receipt or mark paid twice opens one dialog and sends one request',async()=>{
 const pair={currency:'CNY',amount:'10.00',from_participant_id:'b',to_participant_id:'a'};
 const view={currency:'CNY',amount:'10.00',viewKey:'v',from:{id:'b',name:'B'},to:{id:'a',name:'A'}};
 for(const name of ['day-bill','payments'])for(const kind of ['confirm','paid']){
  let sent=0;const dialogs=[];
  const p=loadPage(name,{previewPayment:async()=>({dates:['2026-10-29'],token:'t',transfers:[pair]}),markPayment:async()=>{sent++},markPaid:async()=>{sent++}},{showModal:o=>dialogs.push(o)});
  p.reload=p.load=async()=>{};p.data.multiRows=[view];p.rows=[{key:'k',tripId:'t',view}];
  global.wx={showModal:o=>dialogs.push(o)};
  const tap=()=>p.act({currentTarget:{dataset:{index:0,key:'k',kind}}});
  try{
   const taps=[tap(),tap()];assert.equal(dialogs.length,1,name+' '+kind);
   dialogs[0].success({confirm:true});await Promise.all(taps);assert.equal(p.data.error,'');assert.equal(sent,1,name+' '+kind);
  }finally{delete global.wx}
 }
});

test('tapping the two-person settle button twice opens one dialog and sends one request',async()=>{
 let sent=0;const dialogs=[];
 const p=loadPage('day-bill',{previewPayment:async()=>({dates:['2026-10-29'],token:'t',groups:[{currency:'CNY',amount:'10.00',from_participant_id:'b',to_participant_id:'a'}]}),markPayment:async()=>{sent++},markPaid:async()=>{sent++}},{showModal:o=>dialogs.push(o)});
 p.reload=async()=>{};Object.assign(p.data,{loading:false,date:'2026-10-29',current:'a',labels:{a:'A',b:'B'},transfers:[]});
 const taps=[p.confirmPayment(),p.confirmPayment()];await new Promise(r=>setTimeout(r,20));assert.equal(dialogs.length,1);
 dialogs[0].success({confirm:true});await Promise.all(taps);assert.equal(p.data.error,'');assert.equal(sent,1);
});

test('tapping delete trip or remove member twice opens one dialog and sends one request',async()=>{
 let deleted=0,removed=0;const dialogs=[];
 const p=loadPage('trip-detail',{deleteTrip:async()=>{deleted++},deletePlaceholder:async()=>{removed++}},{showModal:o=>dialogs.push(o),reLaunch(){}});
 p.reload=async()=>{};Object.assign(p.data,{isOwner:true,tripId:'t',memberRows:[{id:'m',label:'小周',removable:true}]});
 let taps=[p.deleteManagedTrip(),p.deleteManagedTrip()];assert.equal(dialogs.length,1);
 dialogs[0].success({confirm:true});await Promise.all(taps);assert.equal(deleted,1);
 const remove=()=>p.removePlaceholder({currentTarget:{dataset:{id:'m'}}});
 taps=[remove(),remove()];assert.equal(dialogs.length,2);
 dialogs[1].success({confirm:true});await Promise.all(taps);assert.equal(removed,1);
});
