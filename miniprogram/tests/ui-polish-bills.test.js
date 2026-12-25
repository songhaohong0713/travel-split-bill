// Stage 3 of the 12/25 polish: the transfer card, the transfer detail, the day
// that cannot be settled yet, and deleting an expense by swiping.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const bill=require('../services/multi-bill')
const detail=require('../services/transfer-detail')

const members=[{id:'me',nickname:'卢',is_current:true},{id:'lv',nickname:'驴'},{id:'ji',nickname:'鸡'}]
const D1='2026-12-19',D2='2026-12-20'
const group=(rows)=>({currency:'CNY',
 responsibility_by_participant:Object.fromEntries(Object.entries(rows).map(([id,[owed]])=>[id,{amount:owed}])),
 paid_by_participant:Object.fromEntries(Object.entries(rows).map(([id,[,paid]])=>[id,{amount:paid}])),
 net_by_participant:Object.fromEntries(Object.entries(rows).map(([id,[,,net]])=>[id,{amount:net}]))})
const balances=(rows)=>Object.entries(rows).filter(([,v])=>Number(v[2])).map(([id,v])=>({currency:'CNY',participant_id:id,amount:v[2]}))
function day(date,rows,transfers){return {date,status:'pending',count:1,groups:[group(rows)],balances:balances(rows),pending:[],carry_entries:[],transfers}}
// 12/19: 驴 and 鸡 each owe me 0.57. 12/20: I owe 驴 63.55 and 鸡 owes 驴 465.39.
function ledger(){
 const mine={status:'pending',currency:'CNY',amount:'62.41',from_participant_id:'me',to_participant_id:'lv',dates:[D1,D2]}
 const theirs={status:'pending',currency:'CNY',amount:'465.96',from_participant_id:'ji',to_participant_id:'lv',dates:[D1,D2]}
 return {members:['ji','lv','me'],currency:'CNY',payments:[],payer_marks:[],expense_summaries:[],days:[
  day(D2,{me:['67.69','4.14','-63.55'],lv:['67.69','596.63','528.94'],ji:['465.39','0.00','-465.39']},[mine,theirs]),
  day(D1,{me:['0.57','1.71','1.14'],lv:['0.57','0.00','-0.57'],ji:['0.57','0.00','-0.57']},[mine,theirs])]}
}
const who=(list,current)=>{const known=bill.people(list,current);return id=>known[String(id)] || bill.unknown(id)}

function loadPage(name,api,wxOverrides={}){
 let page;const calls=[]
 const offline={listCachedTrips:()=>[],rememberTrips(){},cacheLedger(){}}
 const wx={getStorageSync(){},setStorageSync(){},showToast(){},showModal(o){calls.push(['modal',o.title]);o.success({confirm:true})},setClipboardData(o){calls.push(['clip',o.data])},navigateTo(o){calls.push(['go',o.url])},...wxOverrides}
 // The shared settle actions ask through the global wx.
 global.wx=wx
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages',name,'index.js'),'utf8'),{Page(p){page=p},require(n){if(n.endsWith('/ledger-view')){const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/ledger-view.js'),'utf8'),{module,wx,require(r){return r==='./api'?api:require(path.join(__dirname,'../services',r))},Date,Promise});return module.exports}if(n.endsWith('/api'))return api;if(n.endsWith('/offline-trips'))return offline;return require(path.join(__dirname,'../pages',name,n))},wx,Date,Promise})
 return {...page,data:structuredClone(page.data),setData(v){Object.assign(this.data,v)},calls}
}

test('the card names both sides by nickname and offers at most two buttons',()=>{
 const row=(r,list=members)=>bill.transferRow({status:'pending',currency:'CNY',amount:'62.41',dates:[D1,D2],...r},{who:who(list,'me'),current:'me',payments:[],marks:[{id:'mk',marked_by:'ji',marked_at:'2026-12-25T01:55:00',dates:[D1,D2]}],now:new Date('2026-12-25T09:00:00')})
 const pay=row({from_participant_id:'me',to_participant_id:'lv'})
 assert.deepEqual([pay.heading,pay.badge.label,pay.badge.tone,pay.title,pay.from.initial,pay.to.initial,pay.amountTone,pay.line],['你要付','待付款','payable','卢 → 驴','卢','驴','payable','12/19–12/20'])
 assert.deepEqual(pay.actions.map(a=>a.label),['复制金额','我已付款'])
 const receive=row({from_participant_id:'ji',to_participant_id:'me'})
 assert.deepEqual([receive.heading,receive.badge.label,receive.amountTone],['你要收','待收款','receivable'])
 assert.deepEqual(receive.actions.map(a=>a.kind),['remind','confirm'])
 const marked=row({status:'marked',mark_id:'mk',from_participant_id:'ji',to_participant_id:'me'})
 assert.deepEqual([marked.badge.label,marked.line,marked.actions.map(a=>a.label)],['待确认收款','鸡 说今天 01:55 已付款',['确认已收款']])
 const others=row({from_participant_id:'ji',to_participant_id:'lv'})
 assert.deepEqual([others.role,others.amountTone,others.brief,others.actions.length],['other','plain','等鸡付款',0])
 for(const view of [pay,receive,marked,others])assert.ok(view.actions.length<=2)
})

test('the card still reads well before anyone has a nickname',()=>{
 const bare=[{id:'me',is_current:true},{id:'lv'},{id:'ji'}]
 const view=bill.transferRow({status:'pending',currency:'CNY',amount:'10.00',dates:[D1],from_participant_id:'me',to_participant_id:'lv'},{who:who(bare,'me'),current:'me',payments:[],marks:[]})
 assert.deepEqual([view.heading,view.title,view.from.initial,view.to.initial],['你要付','我 → 成员1','我','成'])
 assert.match(bill.confirmation(view,'paid').title,/已付给 成员1 ¥10.00/)
})

test('transfer detail: the total equals the transfer when I settle with one person',()=>{
 const l=ledger()
 // Only 驴 and I have anything open, so the two days add up to the transfer.
 l.days[1].groups=[group({me:['0.57','1.71','1.14'],lv:['1.14','0.00','-1.14'],ji:['0.00','0.00','0.00']})]
 l.days[1].balances=balances({me:[0,0,'1.14'],lv:[0,0,'-1.14']})
 const row=detail.find(l,{dates:[D1,D2],from:'me',to:'lv',currency:'CNY'})
 assert.equal(row.amount,'62.41')
 const view=detail.explain({ledger:l,row,who:who(members,'me'),currentId:'me'})
 assert.deepEqual(view.lines.map(x=>[x.title,x.amountText,x.tone,x.detail]),[
  ['12月20日','要付 ¥63.55','payable','你应承担 ¥67.69，自己已付 ¥4.14'],
  ['12月19日','要收 ¥1.14','receivable','你应承担 ¥0.57，自己已付 ¥1.71']])
 assert.deepEqual([view.totalLabel,view.totalText,view.totalTone,view.sentence],['合计要付','¥62.41','payable',''])
 assert.equal(detail.mergedNote(row.dates),'12/19、12/20 两天合并成一笔')
})

test('transfer detail: the total is not forced to match when I settle with several people',()=>{
 const l=ledger()
 // I owe 100 in all over the two days, 60 of it to 驴 and 40 to 鸡.
 const toLv={status:'pending',currency:'CNY',amount:'60.00',from_participant_id:'me',to_participant_id:'lv',dates:[D1,D2]}
 const toJi={status:'pending',currency:'CNY',amount:'40.00',from_participant_id:'me',to_participant_id:'ji',dates:[D1,D2]}
 l.days=[day(D2,{me:['90.00','0.00','-90.00'],lv:['0.00','50.00','50.00'],ji:['0.00','40.00','40.00']},[toLv,toJi]),day(D1,{me:['10.00','0.00','-10.00'],lv:['0.00','10.00','10.00'],ji:['0.00','0.00','0.00']},[toLv,toJi])]
 const row=detail.find(l,{dates:[D1,D2],from:'me',to:'lv',currency:'CNY'})
 const view=detail.explain({ledger:l,row,who:who(members,'me'),currentId:'me'})
 assert.equal(view.totalLabel,'')
 assert.equal(view.sentence,'你这几天一共要付 ¥100.00，其中 ¥60.00 付给驴')
 assert.deepEqual(view.lines.map(x=>x.amountText),['要付 ¥90.00','要付 ¥10.00'])
})

test('transfer detail: a transfer between others follows the payer and never says 你',()=>{
 const l=ledger()
 const row=detail.find(l,{dates:[D1,D2],from:'ji',to:'lv',currency:'CNY'})
 const view=detail.explain({ledger:l,row,who:who(members,'me'),currentId:'me'})
 assert.deepEqual(view.lines.map(x=>[x.amountText,x.detail]),[['要付 ¥465.39','鸡应承担 ¥465.39，自己已付 ¥0.00'],['要付 ¥0.57','鸡应承担 ¥0.57，自己已付 ¥0.00']])
 assert.deepEqual([view.totalLabel,view.totalText],['鸡合计要付','¥465.96'])
 assert.doesNotMatch(JSON.stringify(view),/你/)
})

test('transfer detail: a carry from a settled day is its own line',()=>{
 const l=ledger()
 l.days[0].carry_entries=[{kind:'adjustment',participant_id:'me',source_date:'2026-12-18',currency:'CNY',signed_amount:'-5.00',amount:'5.00'}]
 l.days[0].balances=balances({me:[0,0,'-68.55'],lv:[0,0,'533.94'],ji:[0,0,'-465.39']})
 const row={status:'pending',currency:'CNY',amount:'67.41',from_participant_id:'me',to_participant_id:'lv',dates:[D1,D2]}
 const view=detail.explain({ledger:l,row,who:who(members,'me'),currentId:'me'})
 assert.deepEqual([view.lines[0].amountText,[...view.lines[0].notes]],['要付 ¥68.55',['含 12月18日 结清后的补差 −¥5.00']])
 assert.deepEqual([view.totalLabel,view.totalText],['合计要付','¥67.41'])
})

test('the detail page reads the amount from the ledger and reports a changed bill',async()=>{
 const api={getLedger:async()=>ledger(),listExpenses:async()=>[],listTripMembers:async()=>members,listTrips:async()=>[{id:'t',name:'测试'}],
  previewPayment:async()=>({dates:[D1,D2],token:'tok',transfers:[{currency:'CNY',amount:'62.41',from_participant_id:'me',to_participant_id:'lv',plan_id:'p'}]}),
  markPaid:async(t,body)=>{api.sent=body}}
 const p=loadPage('transfer',api)
 // The link carries no amount: only who, when and which currency.
 await p.onLoad({tripId:'t',dates:encodeURIComponent(D1+','+D2),from:'me',to:'lv',currency:'CNY'})
 assert.deepEqual([p.data.card.amountText,p.data.card.heading,p.data.totalLabel,p.data.totalText,p.data.sentence,p.data.copyLabel],['¥62.41','你要付','合计要付','¥62.41','','复制账单，发给驴核对'])
 assert.deepEqual(p.data.actions.map(a=>a.label),['复制金额','我已付款'])
 await p.act({currentTarget:{dataset:{kind:'paid'}}})
 assert.deepEqual(JSON.parse(JSON.stringify(api.sent)),{dates:[D1,D2],token:'tok',currency:'CNY',from_participant_id:'me',to_participant_id:'lv',plan_id:'p'})
 const others=loadPage('transfer',api)
 await others.onLoad({tripId:'t',dates:encodeURIComponent(D1+','+D2),from:'ji',to:'lv',currency:'CNY'})
 // 鸡's transfer is no longer in the proposal.
 assert.equal(others.data.gone,true)
 const gone=loadPage('transfer',{...api,previewPayment:async()=>({dates:[D1,D2],token:'tok',transfers:[]})})
 await gone.onLoad({tripId:'t',dates:encodeURIComponent(D1+','+D2),from:'me',to:'lv',currency:'CNY'})
 assert.deepEqual([gone.data.gone,gone.data.card,gone.data.actions.length],[true,null,0])
 assert.match(fs.readFileSync(path.join(__dirname,'../pages/transfer/index.wxml'),'utf8'),/账单有变化，请返回刷新/)
 assert.ok(JSON.parse(fs.readFileSync(path.join(__dirname,'../app.json'),'utf8')).pages.includes('pages/transfer/index'))
})

function billApi({mine,owner,status='pending'}){
 const records=[{id:'own',occurred_at:D2,is_creator:mine,payload:{settlement_currency:'CNY',expenses:[{payer_id:'me',items:[{amount:{currency:'CNY',amount:'10'}}]}]}},{id:'theirs',occurred_at:D2,is_creator:false,payload:{settlement_currency:'CNY',expenses:[{payer_id:'lv',items:[{amount:{currency:'CNY',amount:'20'}}]}]}}]
 const l=ledger();l.days[0].status=status;l.days[0].pending=[{currency:'CNY',amount:'63.55',from_participant_id:'me',to_participant_id:'lv'}]
 const api={deleted:[],getLedger:async()=>l,listExpenses:async()=>records,listTripMembers:async()=>members.map(m=>({...m,is_owner:owner && m.id==='me'})),listTrips:async()=>[{id:'t',name:'测试',is_owner:owner}],deleteExpense:async(t,id)=>{api.deleted.push(id)}}
 return api
}
const swipe=(p,id,dx,dy=0)=>{p.rowTouchStart({currentTarget:{dataset:{id}},touches:[{clientX:200,clientY:100}]});p.rowTouchMove({touches:[{clientX:200+dx,clientY:100+dy}]});p.rowTouchEnd()}

test('only the recorder or the trip creator can swipe an expense away',async()=>{
 const api=billApi({mine:true,owner:false})
 const p=loadPage('day-bill',api)
 await p.onLoad({tripId:'t',date:D2})
 assert.deepEqual(p.data.expenseRows.map(r=>[r.id,r.canDelete]),[['own',true],['theirs',false]])
 assert.equal(p.data.deleteHint,'自己记的可左滑删除')
 // Not the recorder and not the creator: the row stays where it is.
 swipe(p,'theirs',-80);assert.equal(p.data.swipedId,'')
 await p.deleteRow({currentTarget:{dataset:{id:'theirs'}}});assert.deepEqual(api.deleted,[])
 // Scrolling down is not a swipe.
 swipe(p,'own',-30,90);assert.equal(p.data.swipedId,'')
 swipe(p,'own',-80);assert.equal(p.data.swipedId,'own')
 // A tap on an open row closes it and does not open the expense.
 p.openExpense({currentTarget:{dataset:{id:'own'}}});assert.equal(p.data.swipedId,'');assert.equal(p.calls.filter(c=>c[0]==='go').length,0)
 swipe(p,'own',-80);await p.deleteRow({currentTarget:{dataset:{id:'own'}}})
 assert.deepEqual(api.deleted,['own'])
 const creator=loadPage('day-bill',billApi({mine:false,owner:true}))
 await creator.onLoad({tripId:'t',date:D2})
 assert.deepEqual([creator.data.expenseRows.every(r=>r.canDelete),creator.data.deleteHint],[true,'左滑可删除'])
 const guest=loadPage('day-bill',billApi({mine:false,owner:false}))
 await guest.onLoad({tripId:'t',date:D2})
 assert.deepEqual([guest.data.expenseRows.some(r=>r.canDelete),guest.data.deleteHint],[false,''])
})

test('a day that cannot be settled yet shows when it can, without cards or buttons',async()=>{
 const today=new Date(),iso=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`
 const api=billApi({mine:true,owner:false,status:'recording'})
 const led=await api.getLedger();led.days[0].date=iso;led.days[0].transfers=[]
 const page=loadPage('day-bill',{...api,getLedger:async()=>led,listExpenses:async()=>[]})
 await page.onLoad({tripId:'t',date:iso})
 assert.deepEqual([page.data.waitCard.title,page.data.waitCard.text,page.data.cardCount,page.data.myRows.length],['明天可以结清','今天还可能继续记账，金额会变。目前你要付驴 ¥63.55。',0,0])
 assert.equal(page.data.statusLabel,'明天可结清')
})

test('the status tag beside the date gives way to the transfer cards',()=>{
 const wxml=fs.readFileSync(path.join(__dirname,'../pages/day-bill/index.wxml'),'utf8')
 assert.match(wxml,/wx:if="\{\{!loading && !cardCount && \(day \|\| allSettled\) && statusLabel\}\}" class="badge/)
 assert.match(wxml,/<transfer-card/)
 assert.doesNotMatch(wxml,/复制账单/)
 const card=fs.readFileSync(path.join(__dirname,'../components/transfer-card/index.wxml'),'utf8')
 // 「提醒」 must stay a share button so the page's onShareAppMessage receives it.
 assert.match(card,/item\.kind === 'remind'\}\}" class="tbutton" open-type="share"/)
})
