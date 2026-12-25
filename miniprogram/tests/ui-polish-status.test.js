// Stage 1 of the 12/25 polish: one set of status words, the days a combined
// settlement counts, and the single "≈".
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const status=require('../services/payment-status')
const bill=require('../services/multi-bill')

const names={me:'卢',lv:'驴',ji:'鸡'}

test('a day that cannot be settled yet says when it can',()=>{
 const today='2026-12-25'
 assert.equal(status.recordingLabel('2026-12-25',{today}),'明天可结清')
 assert.equal(status.recordingLabel('2027-01-01',{today}),'1月2日可结清')
 assert.equal(status.recordingLabel('2026-12-31',{today}),'1月1日可结清')
 // Settled as a whole: every day waits until the last day has passed.
 const trip={settlement_cadence:'trip',end_date:'2026-12-28'}
 assert.equal(status.recordingLabel('2026-12-24',{today,trip}),'旅行后结清')
 assert.equal(status.recordingLabel('2026-12-29',{today:'2026-12-29',trip}),'明天可结清')
 assert.deepEqual(status.dayStatus({date:today,status:'recording'},{today,currentId:'me',names}),{label:'明天可结清',tone:'recording'})
})

test('a day follows its own balance when the combined transfer points the other way',()=>{
 // On 12/19 驴 owes me; over 12/19–12/20 together I owe 驴.
 const day={date:'2026-12-19',status:'pending',
  pending:[{currency:'CNY',amount:'1.14',from_participant_id:'lv',to_participant_id:'me'}],
  transfers:[{status:'pending',currency:'CNY',amount:'62.41',from_participant_id:'me',to_participant_id:'lv',dates:['2026-12-19','2026-12-20']}]}
 assert.deepEqual(status.dayStatus(day,{currentId:'me',names}),{label:'待收款',tone:'receivable'})
 const next={...day,date:'2026-12-20',pending:[{currency:'CNY',amount:'63.55',from_participant_id:'me',to_participant_id:'lv'}]}
 assert.deepEqual(status.dayStatus(next,{currentId:'me',names}),{label:'待付款',tone:'payable'})
 // A mark on the combined transfer shows on the day that points the same way.
 const marked={...next,transfers:[{...day.transfers[0],status:'marked',mark_id:'m'}]}
 assert.deepEqual(status.dayStatus(marked,{currentId:'me',names}),{label:'等驴确认',tone:'waiting'})
 assert.equal(status.dayStatus({...day,transfers:marked.transfers},{currentId:'me',names}).label,'待收款')
})

test('tones: paying is amber, receiving is green, the rest is grey',()=>{
 const t={currency:'CNY',amount:'10.00',from_participant_id:'me',to_participant_id:'lv',status:'pending'}
 const tone=(row,currentId)=>status.transferStatus(row,{currentId,names}).tone
 assert.deepEqual([tone(t,'me'),tone(t,'lv'),tone(t,'ji')],['payable','receivable','waiting'])
 const marked={...t,status:'marked',mark:{id:'m',marked_at:'2026-12-20T14:20:00'}}
 assert.deepEqual([tone(marked,'me'),tone(marked,'lv'),tone(marked,'ji')],['waiting','receivable','waiting'])
 assert.equal(status.transferStatus(t,{currentId:'ji',names}).label,'待结清')
 assert.equal(tone({...t,status:'settled'},'me'),'settled')
 const css=fs.readFileSync(path.join(__dirname,'../styles/round2.wxss'),'utf8')
 assert.match(css,/\.badge\.receivable \{ background:var\(--brand-green-subtle\)/)
 assert.match(css,/\.badge\.waiting,\.badge\.recording,\.badge\.settled \{ background:var\(--bg-subtle\); color:var\(--text-secondary\)/)
})

test('a converted amount carries one ≈',()=>{
 const record={id:'e',occurred_at:'2026-12-20',payload:{title:'酒店',expenses:[{payer_id:'lv',settlement_currency:'CNY',reference_rate:'0.004982',items:[{item_id:'i',amount:{currency:'KRW',amount:'50000'},allocation:{me:'0.5',lv:'0.5'}}]}]},
  ledger_summary:{groups:[{currency:'CNY',paid_by_participant:{lv:{amount:'249.10'}},responsibility_by_participant:{me:{amount:'124.55'},lv:{amount:'124.55'}}}]}}
 const people=bill.people([{id:'me',is_current:true},{id:'lv',nickname:'驴'},{id:'ji',nickname:'鸡'}],'me')
 const view=bill.dayView({ledger:{currency:'CNY',days:[],expense_summaries:[]},members:Object.values(people).map(p=>({id:p.id,nickname:p.nickname,is_current:p.current})),currentId:'me',date:'2026-12-20',records:[record]})
 assert.equal(view.expenses[0].settlementText.split('≈').length,2)
 assert.match(view.expenses[0].settlementText,/^≈ ¥/)
})

function loadPage(api){
 let page
 const wx={getStorageSync(){},setStorageSync(){},showToast(){},showModal(o){o.success({confirm:true})},setClipboardData(){},navigateTo(){},setNavigationBarTitle(){}}
 const offline={listCachedTrips:()=>[{id:'t',name:'测试'}],isLocalTrip:()=>false}
 const load=(file)=>{const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services',file),'utf8'),{module,exports:module.exports,wx,require:r=>r==='./api'?api:require(path.join(__dirname,'../services',r)),Date,Promise});return module.exports}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages/day-bill/index.js'),'utf8'),{Page(p){page=p},wx,Date,Promise,require(n){if(n.endsWith('/api'))return api;if(n.endsWith('/offline-trips'))return offline;if(n.endsWith('/ledger-view'))return load('ledger-view.js');if(n.endsWith('/settle-actions'))return load('settle-actions.js');return require(path.join(__dirname,'../services',path.basename(n)))}})
 return {...page,data:structuredClone(page.data),setData(v){Object.assign(this.data,v)}}
}
const members=[{id:'me',nickname:'卢',is_current:true},{id:'lv',nickname:'驴'},{id:'ji',nickname:'鸡'}]
const spend=(id,date,currency,amount)=>({id,occurred_at:date,payload:{title:id,expenses:[{payer_id:'lv',settlement_currency:'CNY',reference_rate:currency==='CNY'?'1':'0.005',items:[{item_id:'i',amount:{currency,amount},allocation:{me:'0.5',lv:'0.5'}}]}]}})
const records=[spend('a','2026-12-19','HKD','2.00'),spend('b','2026-12-20','KRW','50000'),spend('c','2026-12-20','KRW','203820'),spend('d','2026-12-20','JPY','100'),spend('e','2026-12-20','KRW','0'),spend('f','2026-12-25','JPY','12420')]
const threeDays=()=>({currency:'CNY',payments:[],payer_marks:[],expense_summaries:[],days:[
 {date:'2026-12-25',status:'recording',groups:[],transfers:[],carry_entries:[]},
 {date:'2026-12-20',status:'pending',groups:[],transfers:[],carry_entries:[]},
 {date:'2026-12-19',status:'pending',groups:[],transfers:[],carry_entries:[]}]})
const proposal={dates:['2026-12-19','2026-12-20'],token:'tok',transfers:[{currency:'CNY',amount:'62.41',from_participant_id:'me',to_participant_id:'lv',plan_id:'plan'}]}

test('a combined settlement counts only the days it settles',async()=>{
 const p=loadPage({getLedger:async()=>threeDays(),listExpenses:async()=>records,listTripMembers:async()=>members,previewPayment:async()=>proposal})
 await p.onLoad({tripId:'t',dates:encodeURIComponent('2026-12-19,2026-12-20')})
 assert.equal(p.data.multi,true)
 assert.equal(p.data.expenseCount,5)
 assert.equal(p.data.original,'2.00 HKD + 253,820 KRW + 100 JPY')
 assert.deepEqual([...p.data.multiExpenses.map(e=>e.id)],['a','b','c','d','e'])
 // The transfer itself is the server's proposal, untouched.
 assert.deepEqual([p.data.multiRows.length,p.data.multiRows[0].amountText],[1,'¥62.41'])
})

test('once everything is settled the combined bill keeps the days it was opened for',async()=>{
 const p=loadPage({getLedger:async()=>threeDays(),listExpenses:async()=>records,listTripMembers:async()=>members,previewPayment:async()=>({dates:[],token:'tok',transfers:[]})})
 await p.onLoad({tripId:'t',dates:encodeURIComponent('2026-12-19,2026-12-20')})
 assert.equal(p.data.expenseCount,5)
 assert.equal(p.data.statusLabel,'已结清')
})

test('a failed preview is shown as an error, not as settled',async()=>{
 const p=loadPage({getLedger:async()=>threeDays(),listExpenses:async()=>records,listTripMembers:async()=>members,previewPayment:async()=>{throw {message:'网络超时，请稍后重试'}}})
 await p.onLoad({tripId:'t',dates:encodeURIComponent('2026-12-19,2026-12-20')})
 assert.equal(p.data.error,'网络超时，请稍后重试')
 assert.notEqual(p.data.statusLabel,'已结清')
 assert.equal(p.data.multi,false)
})

test('the viewer stays first after coming back to the expense page',async()=>{
 let config
 global.Page=p=>{config=p}
 global.getApp=()=>({globalData:{}})
 global.wx={showToast(){}}
 const api=require('../services/api')
 const original=api.listTripMembers
 api.listTripMembers=async()=>[{id:'lv',nickname:'驴'},{id:'me',nickname:'卢',is_current:true},{id:'ji',nickname:'鸡'}]
 try{
  delete require.cache[require.resolve('../pages/expense/index')]
  require('../pages/expense/index')
  config.data={...config.data,loading:false,tripId:'t',currency:'CNY',settlementCurrency:'CNY',payer:'me',currentMemberId:'me',memberOptions:[],items:[],adjustments:[]}
  config.setData=function(p){Object.assign(this.data,p)}
  await config.onShow()
  assert.deepEqual(config.data.memberOptions.map(m=>m.id),['me','lv','ji'])
 }finally{api.listTripMembers=original}
})
