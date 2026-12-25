// Stage 2 of the 12/25 polish: the expense page.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const f=require('../services/expense-form')

const members=[{id:'a',label:'卢',isCurrent:true},{id:'b',label:'驴'},{id:'c',label:'鸡'}]
const base={amount:'12420',currency:'JPY',settlementCurrency:'CNY',referenceRate:'0.041323',payer:'a',currentMemberId:'a',memberOptions:members,participantIds:['a','b','c'],splitMode:'even',items:[],adjustments:[],title:'',calculationVersion:'v3'}
function pageHarness(api={}){
 const apiPath=require.resolve('../services/api'),saved=require.cache[apiPath];require.cache[apiPath]={id:apiPath,filename:apiPath,loaded:true,exports:api}
 let config;global.Page=p=>{config=p};global.getApp=()=>({globalData:{}});global.wx={redirectTo(){},showToast(){}}
 delete require.cache[require.resolve('../pages/expense/index')];require('../pages/expense/index')
 config.data={...config.data,...base,loading:false,tripId:'t',tripName:'测试',occurredAt:'2026-12-25',today:'2026-12-25'}
 config.setData=function(p,done){Object.assign(this.data,p);if(done)done()}
 if(saved)require.cache[apiPath]=saved;else delete require.cache[apiPath]
 return config
}
const input=(page,handler,dataset,value)=>page[handler]({currentTarget:{dataset},detail:{value}})

test('the default date and the chips for trips before, during, after and without dates',()=>{
 const today='2026-12-25',chips=trip=>f.dateChips(trip,today).map(c=>[c.label,c.value])
 const same=[['今天','2026-12-25'],['昨天','2026-12-24'],['选日期','']]
 const trips={before:{start_date:'2027-01-01',end_date:'2027-01-05'},during:{start_date:'2026-12-23',end_date:'2026-12-29'},after:{start_date:'2026-12-19',end_date:'2026-12-23'},undated:{}}
 for(const trip of Object.values(trips))assert.deepEqual(chips(trip),same)
 assert.equal(f.defaultOccurredAt(trips.before,today),'2026-12-25')
 assert.equal(f.defaultOccurredAt(trips.during,today),'2026-12-25')
 assert.equal(f.defaultOccurredAt(trips.after,today),'2026-12-23')
 assert.equal(f.defaultOccurredAt(trips.undated,today),'2026-12-25')
 // The last day of an ended trip is not one of the two quick chips: it shows in the third.
 const page=pageHarness();page.sync({tripStartDate:'2026-12-19',tripEndDate:'2026-12-23',occurredAt:'2026-12-23'})
 assert.deepEqual([page.data.dateChoice,page.data.dateLabel],['calendar','12月23日'])
 page.sync({occurredAt:'2026-12-25'});assert.equal(page.data.dateChoice,'today')
 assert.equal(f.dateLabel('2027-01-02',today),'2027年1月2日')
})

test('one note under the date, the first that applies',()=>{
 const today='2026-12-25',note=d=>f.receiptDateIssue({today,occurredAt:today,...d})
 assert.deepEqual(note({receiptDate:'2026-12-08',tripStartDate:'2027-01-01',tripEndDate:'2027-01-05'}),{level:'warn',text:'小票日期是 12/8，现在记在 12/25'})
 assert.deepEqual(note({receiptDate:'2024-11-26',dateFromReceipt:true,occurredAt:'2024-11-26'}),{level:'warn',text:'小票年份与今年不同，请核对消费日期 2024-11-26'})
 const before={tripStartDate:'2027-01-01',tripEndDate:'2027-01-05'}
 assert.deepEqual(note(before),{level:'plain',text:'出发前的消费，明天就可以结清'})
 assert.equal(note({...before,occurredAt:'2026-12-24'}).text,'出发前的消费，现在就可以结清')
 assert.equal(note({...before,occurredAt:'2026-12-30'}).text,'出发前的消费，12月31日可以结清')
 assert.equal(note({...before,tripCadence:'trip'}).text,'出发前的消费，旅行结束后一起结清')
 assert.deepEqual(note({tripStartDate:'2026-12-19',tripEndDate:'2026-12-23'}),{level:'plain',text:'12/25 在行程外，可以照常保存'})
 assert.equal(note({tripStartDate:'2026-12-23',tripEndDate:'2026-12-29'}),null)
 // A grey note never asks for a decision; a receipt dated outside the trip still does.
 assert.equal(f.receiptDateNeedsChoice({today,occurredAt:today,...before}),false)
 assert.equal(f.receiptDateNeedsChoice({today,occurredAt:'2024-11-26',receiptDate:'2024-11-26',dateFromReceipt:true,tripStartDate:'2026-12-23',tripEndDate:'2026-12-29'}),true)
})

test('a trip not yet started: today in JPY gets a rate and saves',async()=>{
 let saved;const asked=[]
 const page=pageHarness({listTripMembers:async()=>[{id:'a',is_current:true},{id:'b'}],listExpenses:async()=>[],
  getExchangeRate:async(date,from,to)=>{asked.push([date,from,to]);return {rate:'0.041323',provider:'frankfurter',effective_date:date,requested_date:date,rate_date:date}},
  createExpense:async(t,d,payload)=>{saved={d,payload};return {occurred_at:d}}})
 page.setData({dateTouched:false,occurredAt:''})
 await page.selectTrip({id:'t',name:'深圳',default_currency:'CNY',start_date:'2027-01-13',end_date:'2027-01-18'})
 assert.equal(page.data.occurredAt,'2026-12-25')
 input(page,'onCurrency',{},page.data.currencies.indexOf('JPY'));await page.refreshRate()
 assert.deepEqual(asked.at(-1),['2026-12-25','JPY','CNY'])
 assert.deepEqual([page.data.referenceRate,page.data.prepay,page.data.dateNote.text],['0.041323',false,'出发前的消费，明天就可以结清'])
 input(page,'onField',{field:'amount'},'30000');await page.save()
 assert.equal(saved.d,'2026-12-25')
 assert.equal(saved.payload.expenses[0].reference_rate,'0.041323')
 assert.equal(saved.payload.expenses[0].items[0].amount.amount,'30000')
})

test('six kinds of discount and surcharge: the sign follows the kind and the kind survives a reload',()=>{
 const page=pageHarness()
 for(const type of f.ADJUSTMENT_TYPES){page.addAdjustment({currentTarget:{dataset:{type:type.key}}});const row=page.data.adjustments.at(-1);row.id='adj-'+type.key;page.sync({adjustments:page.data.adjustments});input(page,'onAdjustment',{id:row.id},'100')}
 assert.deepEqual(page.data.adjustments.map(a=>[a.reason,a.amount]),[['discount','-100'],['coupon','-100'],['tax_free','-100'],['tip','100'],['service_fee','100'],['other','-100']])
 assert.deepEqual(page.data.adjustmentRows.map(r=>[r.label,r.add,r.choose]),[['折扣',false,false],['优惠券',false,false],['免税',false,false],['小费',true,false],['服务费',true,false],['其他',false,true]])
 // Only 「其他」 changes sign.
 input(page,'adjustmentDirection',{id:'adj-other'});input(page,'adjustmentDirection',{id:'adj-tip'})
 assert.deepEqual(page.data.adjustments.slice(-3).map(a=>a.amount),['100','100','100'])
 assert.equal(page.data.totalCheck.text,'12,420 − 100 − 100 − 100 + 100 + 100 + 100 = 12,420 ✓ 与总额一致')
 const payload=f.buildPayload(page.data),bill=payload.expenses[0]
 assert.deepEqual(bill.adjustments.map(a=>[a.reason,a.amount.amount]),[['discount','-100'],['coupon','-100'],['tax_free','-100'],['tip','100'],['service_fee','100'],['other','100']])
 const reopened=f.hydrate({id:'e',occurred_at:'2026-12-25',payload})
 assert.deepEqual(reopened.adjustments.map(a=>[a.reason,a.direction]),[['discount','discount'],['coupon','discount'],['tax_free','discount'],['tip','add'],['service_fee','add'],['other','add']])
 assert.deepEqual(reopened.adjustments.map(a=>f.adjustmentType(a.reason).label),['折扣','优惠券','免税','小费','服务费','其他'])
})

test('an older reason shows as 其他 and is written back unchanged; a refund someone received stays out of the total',()=>{
 const payload={title:'商户',participants:['a','b','c'],settlement_currency:'CNY',expenses:[{expense_id:'e',payer_id:'a',settlement_currency:'CNY',reference_rate:'0.041323',items:[{item_id:'1',name:'a',amount:{amount:'1000',currency:'JPY'},allocation:{a:'0.5',b:'0.5'}}],adjustments:[
  {adjustment_id:'x',amount:{amount:'-50',currency:'JPY'},allocation:{a:'0.5',b:'0.5'},reason:'shared_discount_or_refund'},
  {adjustment_id:'y',amount:{amount:'-30',currency:'JPY'},allocation:{b:'1'},reason:'refund',received_by:'b'}]}]}
 const page=pageHarness();page.sync({...f.hydrate({id:'r',occurred_at:'2026-12-25',payload})})
 assert.deepEqual(page.data.adjustmentRows.map(r=>[r.label,r.value,r.choose]),[['其他','50',true]])
 assert.equal(page.data.keptAdjustments,1)
 assert.equal(page.data.totalCheck.text,'1,000 − 50 = 950 ✓ 与总额一致')
 assert.deepEqual(f.buildPayload(page.data).expenses[0].adjustments,payload.expenses[0].adjustments)
})

test('empty rows are left out: an item with nothing in it, a discount without an amount, a cleared amount',async()=>{
 let saved;const page=pageHarness({createExpense:async(t,d,payload)=>{saved=payload;return {occurred_at:d}}})
 page.sync({splitMode:'items',items:[{id:'i1',name:'PLA',amount:'12420',owner:'equal'},{id:'i2',name:'',amount:'',owner:'equal'},{id:'i3',name:'  ',amount:'',owner:'equal'}],adjustments:[{id:'x',amount:'',direction:'discount',reason:'coupon'},{id:'y',amount:'-',direction:'discount',reason:'discount'}]})
 // Clearing an amount leaves nothing behind, not a lone minus sign.
 input(page,'onAdjustment',{id:'x'},'5');input(page,'onAdjustment',{id:'x'},'')
 assert.equal(page.data.adjustments[0].amount,'')
 assert.deepEqual([f.validate(page.data),page.data.itemsSummary,page.data.totalCheck.ok],['','1 项',true])
 assert.notEqual(page.data.responsibilityRows[0].amount,'—')
 await page.save()
 assert.deepEqual(saved.expenses[0].items.map(i=>[i.item_id,i.amount.amount]),[['i1','12420']])
 assert.deepEqual(saved.expenses[0].adjustments,[])
 // Every item empty: the expense is saved as one without items.
 const bare=f.buildPayload({...base,items:[{id:'i2',name:'',amount:''}],adjustments:[]})
 assert.deepEqual(bare.expenses[0].items.map(i=>[i.item_id,i.amount.amount]),[['total','12420']])
 assert.equal(f.validate({...base,items:[{id:'i2',name:'',amount:''}]}),'')
})

test('a wrong row is named, opened and scrolled to',async()=>{
 let writes=0,scrolled;const page=pageHarness({createExpense:async()=>{writes++;return {}}});global.wx.pageScrollTo=o=>{scrolled=o.selector}
 page.sync({splitMode:'items',items:[{id:'i1',name:'a',amount:'4140'},{id:'i2',name:'',amount:''},{id:'i3',name:'b',amount:'4140'},{id:'i4',name:'c',amount:''}]})
 assert.deepEqual(f.problem(page.data),{message:'第 4 项商品的金额不对',section:'items',index:3})
 assert.equal(page.data.showItems,false)
 await page.save()
 assert.deepEqual([writes,page.data.error,page.data.showItems,scrolled],[0,'第 4 项商品的金额不对',true,'#item-row-3'])
 page.sync({items:[{id:'i1',name:'a',amount:'12419'}]})
 assert.deepEqual([page.data.totalCheck.text,page.data.itemDifferenceText],['合计 12,419，还差 1 JPY','还差 1 JPY'])
 page.sync({items:[{id:'i1',name:'a',amount:'12421'}]})
 assert.equal(page.data.totalCheck.note,'多了 1 JPY')
 assert.equal(f.problem(page.data).section,'items')
})

test('thousands separators are display only',async()=>{
 let saved;const page=pageHarness({createExpense:async(t,d,payload)=>{saved=payload;return {occurred_at:d}}})
 assert.deepEqual([f.grouped('12420','JPY'),f.grouped('12420.00','JPY'),f.grouped('1234567.5','CNY'),f.grouped('999','CNY'),f.grouped('','CNY'),f.grouped('12a','CNY')],['12,420','12,420','1,234,567.5','999','','12a'])
 assert.throws(()=>f.units('12,420','JPY'))
 // Typing into a box that still shows the separators keeps the raw number.
 input(page,'onField',{field:'amount'},'1,234,560')
 assert.deepEqual([page.data.amount,page.data.amountDisplay],['1234560','1,234,560'])
 assert.deepEqual(page.data.faces.map(r=>[r.shareValue,r.shareDisplay]),[['411520','411,520'],['411520','411,520'],['411520','411,520']])
 input(page,'onCustomAmount',{id:'a'},'1,000,000')
 assert.equal(page.data.customShares.a,'1000000')
 page.addItem();const id=page.data.items[0].id;input(page,'onItem',{id,field:'amount'},'1,234,560')
 assert.deepEqual([page.data.items[0].amount,page.data.items[0].amountDisplay],['1234560','1,234,560'])
 page.restoreEven();await page.save()
 assert.doesNotMatch(JSON.stringify(saved),/\d,\d/)
 assert.equal(saved.expenses[0].items[0].amount.amount,'1234560')
 // The box in use shows what was typed; the others show the separators.
 const wxml=fs.readFileSync(path.join(__dirname,'../pages/expense/index.wxml'),'utf8')
 assert.match(wxml,/value="\{\{focused === 'amount' \? amount : amountDisplay\}\}"/)
 page.onFocus({currentTarget:{dataset:{focus:'amount'}}});assert.equal(page.data.focused,'amount')
 page.onBlur({currentTarget:{dataset:{focus:'share:a'}}});assert.equal(page.data.focused,'amount')
 page.onBlur({currentTarget:{dataset:{focus:'amount'}}});assert.equal(page.data.focused,'')
})

test('the server preview does not replace the share box being typed in',async()=>{
 const page=pageHarness({previewSettlement:async()=>({groups:[{currency:'CNY',responsibility_by_participant:{a:{amount:'40.00'},b:{amount:'30.00'},c:{amount:'30.00'}}}]})})
 page.sync({currency:'CNY',referenceRate:'1',amount:'100'});page.onFocus({currentTarget:{dataset:{focus:'share:a'}}})
 const before=page.data.faces[0].shareValue
 await page.refreshAuthoritativePreview()
 assert.deepEqual(page.data.faces.map(r=>r.shareValue),[before,'30.00','30.00'])
 page.onUnload()
})

test('only whoever recorded the expense, or the trip creator, may delete it',()=>{
 assert.equal(f.canDelete({is_creator:true},{isCreator:false,memberId:'b'}),true)
 assert.equal(f.canDelete({is_creator:false},{isCreator:true,memberId:'a'}),true)
 assert.equal(f.canDelete({is_creator:false},{isCreator:false,memberId:'b'}),false)
 assert.equal(f.canDelete({is_creator:false,owner_id:'a'},{isCreator:false,memberId:'b'}),false)
 const wxml=fs.readFileSync(path.join(__dirname,'../pages/expense/index.wxml'),'utf8')
 assert.match(wxml,/wx:if="\{\{expenseId && canDelete\}\}" class="head-delete" bindtap="deleteExpense"/)
 assert.match(wxml,/只有记账人或创建者可以删除/)
 assert.doesNotMatch(wxml,/保存并继续|data-continue|更多选项|沿用最近/)
})
