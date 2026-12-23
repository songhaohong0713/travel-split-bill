const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm')
const money=require('../services/money'),ui=require('../services/ledger-view'),payments=require('../services/payments-view')
const root=path.join(__dirname,'..')
global.getApp=()=>({globalData:{}})
function pageData(name){
 let page
 const file=path.join(root,'pages',name,'index.js')
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{Page(p){page=p},wx:{getStorageSync(){},setStorageSync(){}},BigInt,Date,Promise,console,
  require:n=>require(path.join(path.dirname(file),n))})
 return page.data
}

test('HKD and MOP are formatted with their code and two decimals',()=>{
 assert.equal(money.formatMoney('HKD','1234.5'),'1,234.50 HKD')
 assert.equal(money.formatMoney('MOP','8'),'8.00 MOP')
 assert.equal(money.convert('100.06','1.03','MOP'),'103.06')
})

test('every offered currency can be calculated and has a name',()=>{
 for(const name of ['trips','trip-create']){
  const data=pageData(name)
  assert.deepEqual([...data.currencies],['CNY','HKD','MOP','JPY','USD','KRW','EUR'],name)
  for(const code of data.currencies){assert.ok(data.currencyLabels[code].endsWith(' '+code));assert.doesNotThrow(()=>money.units('1',code))}
 }
 const expense=pageData('expense')
 assert.ok(expense.currencies.includes('HKD')&&expense.currencies.includes('MOP'))
 assert.equal(expense.currencyLabels.length,expense.currencies.length)
 expense.currencies.forEach((code,i)=>{assert.ok(expense.currencyLabels[i].endsWith(' '+code));assert.doesNotThrow(()=>money.units('1',code))})
})

test('home and payments pages show an HKD trip',()=>{
 const members=[{id:'a',is_current:true,nickname:'A'},{id:'b',nickname:'B'}]
 const pending=[{currency:'HKD',amount:'10.00',direction:'receivable',from_participant_id:'b',to_participant_id:'a'}]
 const trip={id:'t',name:'香港',default_currency:'HKD',member_count:2,members}
 assert.match(JSON.stringify(ui.tripCard(trip,{pending,day_count:1})),/10\.00 HKD/)
 assert.equal(payments.build({summary:{trips:[{id:'t',pending}]},trips:[trip],membersByTrip:{t:members}}).receivable.text,'10.00 HKD')
})
