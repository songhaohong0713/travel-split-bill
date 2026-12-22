const test=require('node:test')
const assert=require('node:assert/strict')
const f=require('../services/expense-form')
const members=[{id:'a',label:'我'},{id:'b',label:'同行人'}]
const base={tripId:'t',amount:'1001',currency:'JPY',settlementCurrency:'CNY',referenceRate:'0.0471',payer:'a',memberOptions:members,splitMode:'even',items:[],adjustments:[],title:'',calculationVersion:'v3'}
const version=data=>f.buildPayload(data).expenses[0].calculation_version

test('a new expense uses v3 only when the server offers it',()=>{
 assert.equal(version(base),'v3')
 assert.equal(version({...base,calculationVersion:'v2'}),'v2')
 assert.equal(version({...base,calculationVersion:undefined}),'v2')
})

function saved(calculation_version){
 const bill={expense_id:'e',payer_id:'a',reference_rate:'0.0471',reference_rate_source:'manual',items:[{item_id:'i',name:'拉面',amount:{currency:'JPY',amount:'1001.00'},allocation:{a:'0.5',b:'0.5'}}],adjustments:[]}
 if(calculation_version)bill.calculation_version=calculation_version
 return {title:'拉面',participants:['a','b'],settlement_currency:'CNY',expenses:[bill]}
}
const open=(calculation_version,changes={})=>({...base,...f.hydrate({id:'r',revision:1,occurred_at:'2026-12-01',payload:saved(calculation_version)}),...changes})
const item=open().items[0]

for(const old of [undefined,'v2']){
 const name=old||'legacy'
 const kept={
  'title':{title:'拉面和饺子'},
  'date':{occurredAt:'2026-12-02'},
  'receipt':{receiptJobId:'job'},
  'item name':{items:[{...item,name:'味噌拉面'}]},
  'an amount typed again unchanged':{amount:'1001',financialChanged:true},
 }
 for(const [what,changes] of Object.entries(kept))test(`${name}: changing ${what} keeps the saved version`,()=>assert.equal(version(open(old,changes)),old))
 const changed={
  'amount':{amount:'1003',items:[{...item,amount:'1003'}],financialChanged:true},
  'currency':{currency:'USD',financialChanged:true},
  'rate':{referenceRate:'0.0472',financialChanged:true},
  'a saved rate, which sets no flag':{referenceRate:'0.0480'},
  'payer':{payer:'b',financialChanged:true},
  'split':{splitMode:'custom',splitChanged:true,customShares:{a:'1000',b:'1'}},
  'item owner':{splitMode:'items',items:[{...item,owner:'b',ownerChanged:true}]},
  'a discount, which sets no flag':{adjustments:[{id:'x',amount:'-10',direction:'discount'}],items:[{...item,amount:'1011'}]},
  'actual payment':{actualPaymentAmount:'47',actualPaymentCurrency:'CNY'},
 }
 for(const [what,changes] of Object.entries(changed))test(`${name}: changing ${what} moves to v3`,()=>assert.equal(version(open(old,changes)),'v3'))
}

test('a same-currency rate of 1 added by a date change is not a money change',()=>{
 const payload=saved('v2');payload.expenses[0].items[0].amount={currency:'CNY',amount:'10.01'};delete payload.expenses[0].reference_rate
 const d={...base,...f.hydrate({id:'r',payload}),referenceRate:'1',referenceRateSource:'same-currency'}
 assert.equal(version(d),'v2')
})

function loadApi(capabilities){
 const calls=[]
 global.getApp=()=>({globalData:{cloudEnvId:'test-env',cloudService:'travel-split-api'}})
 global.wx={getStorageSync:key=>key==='access_token'?'token':'',setStorageSync(){},removeStorageSync(){},cloud:{callContainer(o){calls.push(o);o.success(o.path.endsWith('/v1/capabilities')?capabilities:{statusCode:201,data:{data:{id:'saved'}}})}}}
 delete require.cache[require.resolve('../services/api')]
 return {api:require('../services/api'),calls}
}
const ok=data=>({statusCode:200,data:{data}})
const missing={statusCode:404,data:{error:{message:'Not Found'}}}
const posts=calls=>calls.filter(c=>c.method==='POST').length

test('the client asks for v3 only from a server that lists it',async()=>{
 assert.equal(await loadApi(ok({calculation_version:'v2',supported_calculation_versions:['v2','v3']})).api.calculationVersion(),'v3')
 assert.equal(await loadApi(ok({calculation_version:'v2'})).api.calculationVersion(),'v2')
 assert.equal(await loadApi(missing).api.calculationVersion(),'v2')
})

test('v3 is never sent to a server that cannot calculate it, v2 still is',async()=>{
 const bill=calculation_version=>({expenses:[{calculation_version}]})
 const old=loadApi(ok({calculation_version:'v2'}))
 await assert.rejects(old.api.createExpense('t','2026-12-22',bill('v3')),e=>/更新/.test(e.message));assert.equal(posts(old.calls),0)
 await old.api.createExpense('t','2026-12-22',bill('v2'));assert.equal(posts(old.calls),1)
 const current=loadApi(ok({calculation_version:'v2',supported_calculation_versions:['v2','v3']}))
 await current.api.createExpense('t','2026-12-22',bill('v3'));await current.api.createExpense('t','2026-12-22',bill('v2'));assert.equal(posts(current.calls),2)
})

function pageHarness(overrides){
 const apiPath=require.resolve('../services/api'),saved=require.cache[apiPath]
 require.cache[apiPath]={id:apiPath,filename:apiPath,loaded:true,exports:overrides}
 let config;global.Page=p=>{config=p};global.getApp=()=>({globalData:{}});global.wx={redirectTo(){}}
 delete require.cache[require.resolve('../pages/expense/index')];require('../pages/expense/index')
 config.setData=function(p){Object.assign(this.data,p)}
 if(saved)require.cache[apiPath]=saved;else delete require.cache[apiPath]
 return config
}

test('preview and save use the version read when the page opens',async()=>{
 const sent=[]
 const p=pageHarness({ensureAuthenticated:async()=>{},calculationVersion:async()=>'v3',listTrips:async()=>[{id:'t',name:'东京',default_currency:'CNY'}],ledgerSummary:async()=>({trips:[]}),listTripMembers:async()=>[{id:'a',is_current:true,nickname:'我'},{id:'b',nickname:'同行人'}],previewSettlement:async(t,payload)=>{sent.push(payload);return {groups:[]}},createExpense:async(t,d,payload)=>{sent.push(payload);return {}}})
 await p.onLoad({tripId:'t'});p.sync({amount:'10.01'})
 await p.refreshAuthoritativePreview();await p.save();if(p.onUnload)p.onUnload()
 assert.deepEqual(sent.map(s=>s.expenses[0].calculation_version),['v3','v3'])
})

test('a same-currency split shows the cents the server will save',async()=>{
 const amounts={a:{currency:'CNY',amount:'5.00'},b:{currency:'CNY',amount:'5.01'}}
 const p=pageHarness({previewSettlement:()=>new Promise(r=>setTimeout(()=>r({groups:[{currency:'CNY',responsibility_by_participant:amounts}]}),5))})
 p.data={...p.data,...base,loading:false,occurredAt:'2026-12-22',currentMemberId:'a'}
 p.sync({currency:'CNY',amount:'10.01',referenceRate:'1'})
 assert.deepEqual(p.data.responsibilityRows.map(r=>r.amount),['5.01','5.00'])
 await p.refreshAuthoritativePreview();p.onUnload()
 assert.deepEqual(p.data.responsibilityRows.map(r=>[r.amount,r.originalText,r.convertedText]),[['5.00','¥5.00',''],['5.01','¥5.01','']])
 assert.match(p.data.shareNote,/5\.01/)
})

test('a server preview is dropped when the form changed while it was on its way',async()=>{
 const p=pageHarness({previewSettlement:()=>new Promise(r=>setTimeout(()=>r({groups:[{currency:'CNY',responsibility_by_participant:{a:{amount:'1.11'},b:{amount:'2.22'}}}]}),5))})
 p.data={...p.data,...base,loading:false,occurredAt:'2026-12-22',currentMemberId:'a'}
 p.sync({currency:'CNY',amount:'10.00',referenceRate:'1'})
 const pending=p.refreshAuthoritativePreview();p.sync({amount:'20.00'});await pending;p.onUnload()
 assert.deepEqual(p.data.responsibilityRows.map(r=>r.amount),['10.00','10.00'])
})
