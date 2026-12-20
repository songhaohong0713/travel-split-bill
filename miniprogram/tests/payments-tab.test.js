const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const view=require('../services/payments-view')

const now=new Date('2026-11-15T21:00:00')
const summary={trips:[
 {id:'t',pending:[
  {currency:'CNY',amount:'186.00',from_participant_id:'lin',to_participant_id:'me',direction:'receivable',status:'marked',mark:{id:'m1',marked_by:'lin',marked_at:'2026-11-15T20:14:00',dates:['2026-11-13','2026-11-14']},dates:['2026-11-13','2026-11-14']},
  {currency:'CNY',amount:'240.00',from_participant_id:'zhou',to_participant_id:'me',direction:'receivable',status:'pending',mark:null,dates:['2026-11-13','2026-11-14'],plan_id:'p'},
  {currency:'CNY',amount:'60.00',from_participant_id:'mia',to_participant_id:'me',direction:'receivable',status:'pending',mark:null,dates:['2026-11-14']},
  {currency:'CNY',amount:'0.00',from_participant_id:null,to_participant_id:'me',direction:'offset',status:'pending',mark:null,dates:['2026-11-12']}]},
 {id:'u',pending:[
  {currency:'CNY',amount:'212.50',from_participant_id:'me',to_participant_id:'jie',direction:'payable',status:'pending',mark:null,dates:['2026-10-27','2026-10-28']},
  {currency:'JPY',amount:'500',from_participant_id:'me',to_participant_id:'jie',direction:'payable',status:'marked',mark:{id:'m2',marked_by:'me',marked_at:'2026-11-15T09:00:00',dates:['2026-10-28']},dates:['2026-10-28']}]}]}
const trips=[{id:'t',name:'札幌 4 人行'},{id:'u',name:'东京双人'}]
const membersByTrip={t:[{id:'me',is_current:true},{id:'lin',nickname:'小林'},{id:'zhou',nickname:'阿周'},{id:'mia',nickname:'Mia',is_placeholder:true}],u:[{id:'me',is_current:true},{id:'jie',nickname:'阿杰'}]}

test('the tab groups transfers by what the user has to do (07)',()=>{
 const r=view.build({summary,trips,membersByTrip,now})
 assert.deepEqual(r.groups.map(g=>g.title),['等你确认收款 · 1','你要付 · 2','等对方付款 · 2'])
 const [confirm]=r.groups[0].rows
 assert.deepEqual([confirm.title,confirm.amountText,confirm.place,confirm.statusLabel,confirm.note,confirm.actions.map(a=>a.label)],['小林 → 你','¥186.00','札幌 4 人行 · 11/13–11/14 共 2 天','小林已标记付款','小林 说已在今天 20:14 付款，收到后请确认',['确认已收款']])
 const [pay,marked]=r.groups[1].rows
 assert.deepEqual([pay.title,pay.statusLabel,pay.actions.map(a=>a.label)],['你 → 阿杰','待付款',['复制金额','我已付款']])
 assert.deepEqual([marked.statusLabel,marked.note,marked.revokeMark,marked.actions.length],['等阿杰确认','今天 09:00 已标记付款',true,0])
 const [zhou,mia]=r.groups[2].rows
 assert.deepEqual(zhou.actions.map(a=>a.kind),['remind'])
 assert.deepEqual([mia.place,mia.actions.map(a=>a.label)],['占位成员 · 可代为标记',['标记已收']])
 // Offsets are nobody's money; the badge counts every row in the two action groups.
 assert.equal(r.groups.flatMap(g=>g.rows).some(x=>x.amount==='0.00'),false)
 assert.equal(r.count,3)
 assert.equal(r.count,r.groups[0].rows.length+r.groups[1].rows.length)
 assert.equal(view.actionCount(summary),r.count)
 assert.equal(r.subtitle,'所有旅行汇总 · 3 件事等你处理')
 assert.deepEqual(r.receivable,{text:'¥486.00',note:'3 笔 · 1 段旅行'})
 assert.deepEqual(r.payable,{text:'¥212.50 / 500 JPY',note:'2 笔 · 1 段旅行'})
})

test('a marked payment stays in 等你确认收款 and the todo count matches both action groups',()=>{
 const walkthrough={trips:[
  {id:'a',pending:[
   {currency:'CNY',amount:'255.33',from_participant_id:'lu',to_participant_id:'me',direction:'receivable',status:'marked',mark:{id:'m1',marked_by:'lu',marked_at:'2026-10-02T01:55:00',dates:['2026-10-02']},dates:['2026-10-02']},
   {currency:'CNY',amount:'174.90',from_participant_id:'lu',to_participant_id:'me',direction:'receivable',status:'marked',mark:{id:'m2',marked_by:'lu',marked_at:'2026-10-05T01:55:00',dates:['2026-10-05']},dates:['2026-10-05']}]},
  {id:'b',pending:[
   {currency:'CNY',amount:'80.00',from_participant_id:'me',to_participant_id:'lu',direction:'payable',status:'pending',mark:null,dates:['2026-10-06']},
   {currency:'CNY',amount:'40.00',from_participant_id:'me',to_participant_id:'lu',direction:'payable',status:'marked',mark:{id:'m3',marked_by:'me',marked_at:'2026-10-07T09:00:00',dates:['2026-10-07']},dates:['2026-10-07']}]}]}
 const walkthroughTrips=[{id:'a',name:'1002札幌'},{id:'b',name:'1005'}]
 const walkthroughMembers={a:[{id:'me',is_current:true},{id:'lu',nickname:'驴'}],b:[{id:'me',is_current:true},{id:'lu',nickname:'驴'}]}
 const r=view.build({summary:walkthrough,trips:walkthroughTrips,membersByTrip:walkthroughMembers,now})
 assert.deepEqual(r.groups.map(g=>g.title),['等你确认收款 · 2','你要付 · 2'])
 assert.equal(r.groups[0].rows.every(row=>row.actions.some(a=>a.kind==='confirm')),true)
 assert.equal(r.count,4)
 assert.equal(r.count,r.groups[0].rows.length+r.groups[1].rows.length)
 assert.equal(view.actionCount(walkthrough),4)
 assert.equal(r.subtitle,'所有旅行汇总 · 4 件事等你处理')
 const bill=require('../services/multi-bill')
 assert.equal(r.groups[0].rows[0].other.color,bill.colorForMember('lu'))
 assert.equal(r.groups[1].rows[0].other.color,bill.colorForMember('lu'))
 assert.notEqual(r.groups[0].rows[0].other.color,'#B5523B')
 assert.notEqual(r.groups[0].rows[0].other.color,'#2F5D4E')
})

test('nothing to do hides the groups and says so',()=>{
 const r=view.build({summary:{trips:[{id:'t',pending:[]}]},trips,membersByTrip,now})
 assert.deepEqual([r.groups.length,r.count,r.subtitle],[0,0,'所有旅行汇总 · 没有要处理的事'])
})

function loadPage(api,modal){
 let page;const calls=[]
 const wx={showModal(o){calls.push(['modal',o.title,o.confirmText]);const answer=typeof modal==='function'?modal(o):true;if(answer==='fail')return o.fail({errMsg:'showModal:fail'});o.success({confirm:answer!==false})},showToast(o){calls.push(['toast',o.title])},setClipboardData(o){calls.push(['clip',o.data])},setTabBarBadge(o){calls.push(['badge',o.text])},removeTabBarBadge(){calls.push(['badge',''])},navigateTo(o){calls.push(['nav',o.url])},stopPullDownRefresh(){}}
 const load=file=>{const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services',file),'utf8'),{module,exports:module.exports,wx,require:r=>require(path.join(__dirname,'../services',r)),Date,Promise});return module.exports}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages/payments/index.js'),'utf8'),{Page(p){page=p},wx,Promise,require(n){if(n.endsWith('/api'))return api;return load(path.basename(n)+'.js')}})
 return {...page,data:structuredClone(page.data),setData(v){Object.assign(this.data,v)},calls}
}

test('the page confirms a marked receipt with its mark and refreshes the badge',async()=>{
 const sent=[]
 const api={ledgerSummary:async()=>summary,listTrips:async()=>trips,listTripMembers:async id=>membersByTrip[id],
  previewPayment:async(t,dates)=>{sent.push(['preview',t,dates]);return {dates,token:'tok',transfers:[{currency:'CNY',amount:'186.00',from_participant_id:'lin',to_participant_id:'me'}]}},
  markPayment:async(t,body)=>sent.push(['confirm',t,body]),markPaid:async()=>{throw new Error('wrong endpoint')}}
 const p=loadPage(api)
 await p.onShow()
 assert.equal(p.data.groups.length,3)
 assert.deepEqual([...p.calls.find(c=>c[0]==='badge')],['badge','3'])
 const key=p.data.groups[0].rows[0].key
 await p.act({currentTarget:{dataset:{key,kind:'confirm'}}})
 const [,trip,body]=sent.find(s=>s[0]==='confirm')
 assert.equal(trip,'t')
 assert.deepEqual(JSON.parse(JSON.stringify(body)),{dates:['2026-11-13','2026-11-14'],token:'tok',currency:'CNY',from_participant_id:'lin',to_participant_id:'me',mark_id:'m1'})
 await p.act({currentTarget:{dataset:{key:p.data.groups[1].rows[0].key,kind:'copy'}}})
 assert.deepEqual([...p.calls.at(-1)],['clip','212.50'])
 assert.equal(p.calls.find(c=>c[0]==='modal')[2],'确认收款')
 assert.ok(p.calls.find(c=>c[0]==='modal')[2].length<=4)
})

function receiptApi(overrides={}){
 return {ledgerSummary:async()=>summary,listTrips:async()=>trips,listTripMembers:async id=>membersByTrip[id],
  previewPayment:async(t,dates)=>({dates,token:'tok',transfers:[{currency:'CNY',amount:'186.00',from_participant_id:'lin',to_participant_id:'me'}]}),
  markPayment:async()=>{},markPaid:async()=>{throw new Error('wrong endpoint')},...overrides}
}

test('cancelling confirm receipt restores the button and does not settle',async()=>{
 const sent=[]
 let observedBusy
 const p=loadPage(receiptApi({markPayment:async()=>sent.push('confirm')}),()=>{observedBusy=p.data.busy;return false})
 await p.onShow()
 const key=p.data.groups[0].rows[0].key
 await p.act({currentTarget:{dataset:{key,kind:'confirm'}}})
 assert.equal(observedBusy,true)
 assert.equal(p.data.busy,false)
 assert.equal(p.data.actingKey,'')
 assert.equal(p.data.error,'')
 assert.deepEqual(sent,[])
 assert.equal(p.data.groups[0].rows[0].actions[0].label,'确认已收款')
})

test('a failed confirm modal is not treated as cancel',async()=>{
 const sent=[]
 const p=loadPage(receiptApi({markPayment:async()=>sent.push('confirm')}),()=>'fail')
 await p.onShow()
 await p.act({currentTarget:{dataset:{key:p.data.groups[0].rows[0].key,kind:'confirm'}}})
 assert.match(p.data.error,/确认框无法打开/)
 assert.equal(p.data.busy,false)
 assert.deepEqual(sent,[])
})

test('confirm receipt shows loading after tap and keeps a visible error if the request fails',async()=>{
 let finish,started
 const waiting=new Promise(resolve=>{started=resolve})
 const p=loadPage(receiptApi({markPayment:()=>new Promise((_,reject)=>{finish=()=>reject({message:'确认失败，请重试'});started()})}))
 await p.onShow()
 const key=p.data.groups[0].rows[0].key
 const run=p.act({currentTarget:{dataset:{key,kind:'confirm'}}})
 await waiting
 assert.equal(p.data.busy,true)
 assert.equal(p.data.actingKey,key)
 assert.equal(p.data.actingKind,'confirm')
 finish()
 await run
 assert.equal(p.data.busy,false)
 assert.match(p.data.error,/确认失败/)
 assert.equal(p.data.groups[0].rows.length,1)
})
