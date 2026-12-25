const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const bill=require('../services/multi-bill')

const D='2026-11-14'
const members=[{id:'me',is_current:true},{id:'lin',nickname:'小林'},{id:'zhou',nickname:'阿周'},{id:'mia',nickname:'Mia',is_placeholder:true}]
const group={currency:'CNY',
 paid_by_participant:{me:{amount:'204.00'},lin:{amount:'510.00'},zhou:{amount:'153.00'},mia:{amount:'68.00'}},
 responsibility_by_participant:{me:{amount:'263.50'},lin:{amount:'229.50'},zhou:{amount:'229.50'},mia:{amount:'212.50'}},
 net_by_participant:{me:{amount:'-59.50'},lin:{amount:'280.50'},zhou:{amount:'-76.50'},mia:{amount:'-144.50'}}}
function ledger(){return {currency:'CNY',
 days:[{date:D,status:'pending',groups:[group],balances:[{currency:'CNY',participant_id:'me',amount:'-59.50'}],carry_entries:[],transfers:[
  {status:'pending',currency:'CNY',amount:'59.50',from_participant_id:'me',to_participant_id:'lin',dates:[D]},
  {status:'marked',mark_id:'m1',currency:'CNY',amount:'76.50',from_participant_id:'zhou',to_participant_id:'lin',dates:[D]},
  {status:'settled',payment_id:'p1',currency:'CNY',amount:'144.50',from_participant_id:'mia',to_participant_id:'lin',dates:[D]}]}],
 payments:[{id:'p1',created_by:'lin',created_at:'2026-11-15T09:30:00',on_behalf:{by:'lin',placeholder:'payer'}}],
 payer_marks:[{id:'m1',marked_by:'zhou',marked_at:'2026-11-14T21:02:00',dates:[D]}],
 expense_summaries:[]}}

test('member avatars use the shared neutral palette and keep 我 distinct',()=>{
 const who=bill.people(members,'me')
 assert.equal(who.me.color,'#2F5D4E')
 assert.deepEqual(['lin','zhou','mia'].map(id=>who[id].color),['lin','zhou','mia'].map(id=>bill.colorForMember(id)))
 assert.equal(bill.people(members.slice().reverse(),'me').lin.color,who.lin.color)
 assert.equal(bill.PALETTE.includes('#2F5D4E'),false)
 assert.equal(bill.PALETTE.includes('#B5523B'),false)
 assert.equal(bill.PALETTE.includes('#1A1A17'),false)
})

test('the same member id keeps one avatar color across trips and member order',()=>{
 const pair=bill.people([{id:'me',is_current:true},{id:'lu',nickname:'卢'}],'me')
 const trio=bill.people([{id:'lu',nickname:'卢'},{id:'other',nickname:'同伴'},{id:'me',is_current:true}],'me')
 const again=bill.people([{id:'me',is_current:true},{id:'other'},{id:'lu'}],'me')
 assert.equal(pair.lu.color,bill.colorForMember('lu'))
 assert.equal(trio.lu.color,pair.lu.color)
 assert.equal(again.lu.color,pair.lu.color)
 assert.equal(pair.me.color,'#2F5D4E')
 assert.equal(trio.me.color,'#2F5D4E')
 assert.notEqual(pair.lu.color,'#2F5D4E')
})

test('the 04c day reads as three transfer states from my point of view',()=>{
 const view=bill.dayView({ledger:ledger(),members,currentId:'me',date:D,records:[],now:new Date('2026-11-14T22:00:00')})
 assert.equal(view.statusLabel,'待付款')
 assert.equal(view.transferSummary,'共 3 笔 · 已结清 1 笔')
 const [mine,others,placeholder]=view.rows
 assert.deepEqual([mine.title,mine.subtitle,mine.tone,mine.amountText,mine.unit],['我 → 小林','待付款','payable','¥59.50','人民币'])
 assert.deepEqual(mine.actions.map(a=>a.label),['复制金额','我已付款'])
 assert.deepEqual([mine.heading,mine.badge.label,mine.amountTone,mine.line,mine.from.initial],['你要付','待付款','payable','11/14','我'])
 assert.deepEqual([others.role,others.heading,others.brief,others.amountTone],['other','阿周 付给 小林','等小林确认','plain'])
 assert.deepEqual([others.title,others.subtitle,others.note,others.actions.length],['阿周 → 小林','等小林确认收款','阿周 说已在今天 21:02 付款，等小林确认',0])
 assert.equal(others.mine,false)
 assert.deepEqual([placeholder.title,placeholder.subtitle,placeholder.note,placeholder.revocable],['Mia → 小林','占位成员','已结清 · 小林 11/15 09:30 代为确认',true])
})

test('rows follow 04d for every role, including placeholders and offsets',()=>{
 const who=id=>bill.people(members,'me')[id]
 const row=(r,extra={})=>bill.transferRow({currency:'CNY',amount:'40.00',dates:[D],...r},{who,payments:[],marks:[{id:'mk',marked_by:'me',marked_at:'2026-11-14T20:30:00',dates:[D]}],...extra})
 const iMarked=row({status:'marked',mark_id:'mk',from_participant_id:'me',to_participant_id:'lin'})
 assert.deepEqual([iMarked.subtitle,iMarked.revokeMark,iMarked.actions.length],['等小林确认',true,0])
 const owedToMe=row({status:'pending',from_participant_id:'zhou',to_participant_id:'me'})
 assert.deepEqual([owedToMe.subtitle,owedToMe.actions.map(a=>a.label)],['待收款',['提醒','确认已收款']])
 const markedToMe=row({status:'marked',mark_id:'mk',from_participant_id:'zhou',to_participant_id:'me'})
 assert.deepEqual([markedToMe.subtitle,markedToMe.actions.map(a=>a.kind)],['待确认收款',['confirm']])
 const toPlaceholder=row({status:'pending',from_participant_id:'me',to_participant_id:'mia'})
 assert.equal(toPlaceholder.subtitle,'Mia 是占位成员 · 确认后直接结清')
 assert.match(bill.confirmation(toPlaceholder,'paid').title,/确认已付给 Mia ¥40.00/)
 const fromPlaceholder=row({status:'pending',from_participant_id:'mia',to_participant_id:'me'})
 assert.deepEqual(fromPlaceholder.actions.map(a=>a.label),['标记已收'])
 assert.match(bill.confirmation(fromPlaceholder,'receivedFromPlaceholder').content,/直接结清/)
 const offset=row({status:'pending',from_participant_id:null,to_participant_id:'zhou',amount:'0.00',offset_only:true})
 assert.ok(bill.confirmation(markedToMe,'confirm').confirmText.length<=4)
 assert.equal(bill.confirmation(markedToMe,'confirm').confirmText,'确认收款')
 for(const kind of ['paid','receivedFromPlaceholder','settleForPlaceholders','offset','confirm']){
  const sample=kind==='paid'?toPlaceholder:kind==='receivedFromPlaceholder'?fromPlaceholder:kind==='settleForPlaceholders'?toPlaceholder:kind==='offset'?offset:markedToMe
  assert.ok(bill.confirmation(sample,kind).confirmText.length<=4,kind)
 }
 assert.deepEqual([offset.title,offset.actions.map(a=>a.kind)],['阿周 · 互相抵消',['offset']])
 const span=row({status:'pending',from_participant_id:'me',to_participant_id:'lin',dates:['2026-11-13',D]})
 assert.equal(span.span,'11/13–11/14 共 2 天 · 整笔')
})

test('split detail puts the net on the right and notes adjustments rolled in',()=>{
 const l=ledger()
 l.days[0].carry_entries=[{participant_id:'zhou',source_date:'2026-11-12',currency:'CNY',signed_amount:'10.00'}]
 const [split]=bill.dayView({ledger:l,members,currentId:'me',date:D,records:[]}).splits
 assert.deepEqual(split.members.map(m=>[m.name,m.netText,m.tone]),[['我','-¥59.50','payable'],['小林','+¥280.50','receivable'],['阿周','-¥76.50','payable'],['Mia','-¥144.50','payable']])
 assert.equal(split.members[0].detail,'实付 ¥204.00 · 应承担 ¥263.50')
 assert.equal(split.members[2].carry,'含 11/12 补差 +¥10.00')
 assert.equal(split.members[3].placeholder,true)
})

function loadPage(api,modal=()=>true){
 let page;const calls=[]
 const wx={getStorageSync(){},setStorageSync(){},showToast(){},showModal(o){calls.push(['modal',o.title,o.confirmText]);const answer=typeof modal==='function'?modal(o):modal;if(answer==='fail')return o.fail({errMsg:'showModal:fail'});o.success({confirm:answer!==false})},setClipboardData(o){calls.push(['clip',o.data])},navigateTo(){},setNavigationBarTitle(){}}
 const offline={listCachedTrips:()=>[{id:'t',name:'札幌 4 人行'}],isLocalTrip:()=>false}
 const load=(file,extra)=>{const module={exports:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services',file),'utf8'),{module,exports:module.exports,wx,require:r=>r==='./api'?api:r==='./money'?require('../services/money'):require(path.join(__dirname,'../services',r)),Date,Promise,...extra});return module.exports}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages/day-bill/index.js'),'utf8'),{Page(p){page=p},wx,Date,Promise,require(n){if(n.endsWith('/api'))return api;if(n.endsWith('/offline-trips'))return offline;if(n.endsWith('/ledger-view'))return load('ledger-view.js');if(n.endsWith('/settle-actions'))return load('settle-actions.js');return require(path.join(__dirname,'../services',path.basename(n)))}})
 return {...page,data:structuredClone(page.data),setData(v){Object.assign(this.data,v)},calls}
}

test('the page renders the multi-member bill and settles a row through its own transfer',async()=>{
 const sent=[]
 const api={getLedger:async()=>ledger(),listExpenses:async()=>[],listTripMembers:async()=>members,
  previewPayment:async(t,dates)=>{sent.push(['preview',dates]);return {dates:[D],token:'tok',transfers:[{currency:'CNY',amount:'59.50',from_participant_id:'me',to_participant_id:'lin',plan_id:'plan'}]}},
  markPaid:async(t,body)=>sent.push(['markPaid',body]),markPayment:async(t,body)=>sent.push(['markPayment',body])}
 const p=loadPage(api)
 await p.onLoad({tripId:'t',date:D})
 assert.equal(p.data.multi,true)
 assert.equal(p.data.multiRows.length,3)
 assert.equal(p.data.splits[0].members.length,4)
 await p.act({currentTarget:{dataset:{index:0,kind:'paid'}}})
 assert.deepEqual(JSON.parse(JSON.stringify(sent.find(s=>s[0]==='markPaid')[1])),{dates:[D],token:'tok',currency:'CNY',from_participant_id:'me',to_participant_id:'lin',plan_id:'plan'})
 await p.act({currentTarget:{dataset:{index:0,kind:'copy'}}})
 assert.deepEqual([...p.calls.at(-1)],['clip','59.50'])
 // The viewer's transfer is a card; the rest sit under 「其他人之间」.
 assert.deepEqual([...p.data.myRows.map(r=>r.title)],['我 → 小林'])
 assert.deepEqual([...p.data.otherRows.map(r=>r.title)],['阿周 → 小林','Mia → 小林'])
 assert.equal(p.data.cardCount,3)
})

test('combined settlement title follows the viewer after a payer mark',async()=>{
 const markedLedger=ledger()
 markedLedger.payer_marks=[{id:'m-me',marked_by:'me',marked_at:'2026-11-14T14:20:00',dates:[D],currency:'CNY',amount:'59.50',from_participant_id:'me',to_participant_id:'lin'}]
 const api={getLedger:async()=>markedLedger,listExpenses:async()=>[],listTripMembers:async()=>members,
  previewPayment:async()=>({dates:[D],token:'tok',transfers:[{currency:'CNY',amount:'59.50',from_participant_id:'me',to_participant_id:'lin',plan_id:'plan'}]})}
 const payer=loadPage(api)
 await payer.onLoad({tripId:'t'})
 assert.equal(payer.data.multi,true)
 assert.equal(payer.data.statusLabel,'等小林确认')
 const payeeMembers=members.map(m=>({...m,nickname:m.nickname || (m.id==='me'?'鸡':m.nickname),is_current:m.id==='lin'}))
 const payee=loadPage({...api,listTripMembers:async()=>payeeMembers})
 await payee.onLoad({tripId:'t'})
 assert.equal(payee.data.statusLabel,'待确认收款')
})

test('no 「其他人之间」 group when every transfer involves the viewer',async()=>{
 const onlyMineLedger=ledger()
 onlyMineLedger.days[0].transfers=[{status:'pending',currency:'CNY',amount:'59.50',from_participant_id:'me',to_participant_id:'lin',dates:[D]}]
 const p=loadPage({getLedger:async()=>onlyMineLedger,listExpenses:async()=>[],listTripMembers:async()=>members})
 await p.onLoad({tripId:'t',date:D})
 assert.equal(p.data.otherRows.length,0)
 assert.equal(p.data.myRows.length,1)
 assert.equal(p.data.multiRows.length,1)
})

test('a vanished transfer is not settled blindly, and two-member trips keep their layout',async()=>{
 const api={getLedger:async()=>ledger(),listExpenses:async()=>[],listTripMembers:async()=>members,previewPayment:async()=>({dates:[D],token:'t',transfers:[]}),markPaid:async()=>{throw new Error('must not be called')}}
 const p=loadPage(api)
 await p.onLoad({tripId:'t',date:D})
 await p.act({currentTarget:{dataset:{index:0,kind:'paid'}}})
 assert.match(p.data.error,/账单刚有变化/)
 const pair=loadPage({getLedger:async()=>({days:[{date:D,status:'pending',pending:[],groups:[]}],payments:[]}),listExpenses:async()=>[],listTripMembers:async()=>members.slice(0,2)})
 await pair.onLoad({tripId:'t',date:D})
 assert.equal(pair.data.multi,false)
})

function receiptLedger(){return {currency:'CNY',
 days:[{date:D,status:'pending',groups:[group],balances:[],carry_entries:[],transfers:[
  {status:'marked',mark_id:'m2',currency:'CNY',amount:'76.50',from_participant_id:'zhou',to_participant_id:'me',dates:[D]}]}],
 payments:[],payer_marks:[{id:'m2',marked_by:'zhou',marked_at:'2026-11-14T21:02:00',dates:[D]}],expense_summaries:[]}}

test('confirm receipt uses a four-character modal button and restores after cancel',async()=>{
 const sent=[]
 const api={getLedger:async()=>receiptLedger(),listExpenses:async()=>[],listTripMembers:async()=>members,
  previewPayment:async()=>{sent.push('preview');return {dates:[D],token:'tok',transfers:[{currency:'CNY',amount:'76.50',from_participant_id:'zhou',to_participant_id:'me'}]}},
  markPayment:async()=>sent.push('confirm')}
 let observedBusy
 const p=loadPage(api,()=>{observedBusy=p.data.busy;return false})
 await p.onLoad({tripId:'t',date:D})
 assert.equal(p.data.multiRows[0].actions[0].kind,'confirm')
 await p.act({currentTarget:{dataset:{index:0,kind:'confirm'}}})
 assert.equal(p.calls.find(c=>c[0]==='modal')[2],'确认收款')
 assert.equal(observedBusy,true)
 assert.equal(p.data.busy,false)
 assert.equal(p.data.actingIndex,-1)
 assert.equal(p.data.error,'')
 assert.deepEqual(sent,[])
})

test('a failed confirm modal shows an error instead of staying silent',async()=>{
 const api={getLedger:async()=>receiptLedger(),listExpenses:async()=>[],listTripMembers:async()=>members,previewPayment:async()=>{throw new Error('must not preview')},markPayment:async()=>{throw new Error('must not confirm')}}
 const p=loadPage(api,'fail')
 await p.onLoad({tripId:'t',date:D})
 await p.act({currentTarget:{dataset:{index:0,kind:'confirm'}}})
 assert.match(p.data.error,/确认框无法打开/)
 assert.equal(p.data.busy,false)
})

test('confirm receipt shows loading while the request runs and an error if it fails',async()=>{
 let finish,started
 const waiting=new Promise(resolve=>{started=resolve})
 const api={getLedger:async()=>receiptLedger(),listExpenses:async()=>[],listTripMembers:async()=>members,
  previewPayment:async()=>({dates:[D],token:'tok',transfers:[{currency:'CNY',amount:'76.50',from_participant_id:'zhou',to_participant_id:'me'}]}),
  markPayment:()=>new Promise((_,reject)=>{finish=()=>reject({message:'确认失败，请重试'});started()})}
 const p=loadPage(api)
 await p.onLoad({tripId:'t',date:D})
 const run=p.act({currentTarget:{dataset:{index:0,kind:'confirm'}}})
 await waiting
 assert.equal(p.data.busy,true)
 assert.equal(p.data.actingKind,'confirm')
 finish()
 await run
 assert.equal(p.data.busy,false)
 assert.match(p.data.error,/确认失败/)
})

function copyLedger(days){return {currency:'CNY',days}}
function copyGroup(paid,owed){return {currency:'CNY',paid_by_participant:{ji:{amount:paid}},responsibility_by_participant:{ji:{amount:owed}}}}
function copyRow(from,to,amount,dates){return {from:{id:from},to:{id:to},amount,currency:'CNY',status:'pending',dates}}

test('two-person copy still uses the day expense count and total',()=>{
 const text=bill.copyBillText({tripName:'测试',title:'12月20日 周日',fromName:'鸡',toName:'驴',amountText:'¥124.55',expenseCount:1,original:'50,000 KRW',recording:false})
 assert.equal(text,'测试 · 12月20日 周日\n鸡 应付 驴 ¥124.55\n（1 笔消费，共 50,000 KRW）\n付完请在驴行迹里点「我已付款」')
})

test('makeup-only two-person copy names the source day instead of zero expenses',()=>{
 const text=bill.copyBillText({tripName:'202611 深圳',title:'11月9日 周一',fromName:'驴',toName:'鸡',amountText:'¥0.04',expenseCount:0,original:'',recording:false,carryDates:['2026-11-07']})
 assert.equal(text,'202611 深圳 · 11月9日 周一\n驴 应付 鸡 ¥0.04\n（11月7日 补记的消费转到这天结清）\n付完请在驴行迹里点「我已付款」')
})

test('two-person copy mentions makeup when the day also has expenses',()=>{
 const text=bill.copyBillText({tripName:'202611 深圳',title:'11月9日 周一',fromName:'驴',toName:'鸡',amountText:'¥10.00',expenseCount:1,original:'¥10.00',recording:false,carryDates:['2026-11-07']})
 assert.match(text,/另含 11月7日 补差/)
})

test('multi-person copy writes the payer share for a single payee',()=>{
 const text=bill.copyMultiBillText({tripName:'测试',title:'12月20日 周日',dates:['2026-12-20'],fromName:'鸡',toName:'驴',amountText:'¥85.00',currency:'CNY',payerId:'ji',recording:false,
  ledger:copyLedger([{date:'2026-12-20',groups:[copyGroup('35.00','120.00')],carry_entries:[]}]),
  rows:[copyRow('ji','lu','85.00',['2026-12-20'])]})
 assert.equal(text,'测试 · 12月20日 周日\n鸡 应付 驴 ¥85.00\n（鸡当天应承担 ¥120.00，自己已付 ¥35.00）\n付完请在驴行迹里点「我已付款」')
 assert.doesNotMatch(text,/笔消费/)
})

test('multi-person copy explains a split payment across several payees',()=>{
 const text=bill.copyMultiBillText({tripName:'测试',title:'12月20日 周日',dates:['2026-12-20'],fromName:'鸡',toName:'驴',amountText:'¥50.00',currency:'CNY',payerId:'ji',recording:false,
  ledger:copyLedger([{date:'2026-12-20',groups:[copyGroup('35.00','120.00')],carry_entries:[]}]),
  rows:[copyRow('ji','lu','50.00',['2026-12-20']),copyRow('ji','zhou','35.00',['2026-12-20'])]})
 assert.match(text,/鸡当天应承担 ¥120.00，自己已付 ¥35.00，共需付 ¥85.00，分 2 笔，这是付给驴的一笔/)
})

test('multi-day copy uses a date range and totals those days',()=>{
 const text=bill.copyMultiBillText({tripName:'测试',title:'合并结清',dates:['2026-11-13','2026-11-14'],fromName:'鸡',toName:'驴',amountText:'¥85.00',currency:'CNY',payerId:'ji',recording:false,
  ledger:copyLedger([
   {date:'2026-11-13',groups:[copyGroup('10.00','40.00')],carry_entries:[]},
   {date:'2026-11-14',groups:[copyGroup('25.00','80.00')],carry_entries:[]},
  ]),
  rows:[copyRow('ji','lu','85.00',['2026-11-13','2026-11-14'])]})
 assert.match(text,/^测试 · 11月13日–14日\n/)
 assert.match(text,/鸡这几天应承担 ¥120.00，自己已付 ¥35.00/)
})

test('multi-person copy appends a makeup difference',()=>{
 const text=bill.copyMultiBillText({tripName:'测试',title:'11月14日 周六',dates:['2026-11-14'],fromName:'鸡',toName:'驴',amountText:'¥85.00',currency:'CNY',payerId:'ji',recording:true,
  ledger:copyLedger([{date:'2026-11-14',groups:[copyGroup('35.00','120.00')],carry_entries:[{participant_id:'ji',source_date:'2026-11-12',currency:'CNY',signed_amount:'10.00'}]}]),
  rows:[copyRow('ji','lu','85.00',['2026-11-14'])]})
 assert.match(text,/目前 鸡 应付 驴 ¥85.00/)
 assert.match(text,/金额可能会变，含 11月12日 补差 ¥10.00）/)
 assert.doesNotMatch(text,/我已付款/)
})
