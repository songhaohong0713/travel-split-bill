const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const form=require('../services/expense-form')
const labels=require('../services/member-labels')

function pageHarness(){
 let config
 global.Page=p=>{config=p}
 global.getApp=()=>({globalData:{}})
 global.wx={showToast(){}}
 delete require.cache[require.resolve('../pages/expense/index')]
 require('../pages/expense/index')
 config.data={...config.data,tripId:'t',tripName:'东京',amount:'',currency:'JPY',settlementCurrency:'CNY',payer:'me',currentMemberId:'me',memberOptions:[{id:'me',label:'鸡',isCurrent:true},{id:'friend',label:'驴'}],splitMode:'even',items:[],adjustments:[],today:'2026-12-20',tripStartDate:'2026-11-05',tripEndDate:'2026-11-09',dateTouched:false}
 config.setData=function(p){Object.assign(this.data,p)}
 return config
}

test('expense page uses names and keeps a small 我 tag for the current member',()=>{
 const choices=labels.tripMemberChoices([{id:'a',is_current:true,nickname:'鸡'},{id:'b',nickname:'驴'}])
 assert.deepEqual(choices.map(m=>[m.label,m.isCurrent]),[['鸡',true],['驴',false]])
})

test('empty amount leaves split inputs blank and hides the summary',()=>{
 const p=pageHarness();p.sync({})
 assert.equal(p.data.shareNote,'')
 assert.equal(p.data.convertedText,'')
 assert.deepEqual(p.data.shareRows.map(r=>r.shareValue),['',''])
})

test('editing one share marks the split as manual and restore returns to even',()=>{
 const p=pageHarness();p.sync({amount:'2',referenceRate:'0.04'})
 assert.equal(p.data.splitAdjusted,false)
 assert.match(p.data.shareNote,/2 人平分/)
 p.onCustomAmount({currentTarget:{dataset:{id:'me'}},detail:{value:'2'}})
 assert.equal(p.data.splitMode,'custom')
 assert.equal(p.data.splitAdjusted,true)
 p.restoreEven()
 assert.equal(p.data.splitMode,'even')
 assert.equal(p.data.splitAdjusted,false)
})

test('ended trips default to the last travel day; the chips are the same three for every trip',()=>{
 assert.equal(form.defaultOccurredAt({start_date:'2026-11-05',end_date:'2026-11-09'},'2026-12-20'),'2026-11-09')
 assert.deepEqual(form.dateChips({start_date:'2026-11-05',end_date:'2026-11-09'},'2026-12-20').map(c=>c.label),['今天','昨天','选日期'])
})

test('记一笔 markup no longer shows the old split switch or tinted preview',()=>{
 const wxml=fs.readFileSync(path.join(__dirname,'../pages/expense/index.wxml'),'utf8')
 assert.doesNotMatch(wxml,/平分<\/button>/)
 assert.doesNotMatch(wxml,/按商品<\/button>/)
 assert.doesNotMatch(wxml,/自定义<\/button>/)
 assert.match(wxml,/谁付的钱/)
 assert.doesNotMatch(wxml,/更多选项/)
 assert.match(wxml,/商品明细/)
 assert.match(wxml,/汇率与实际扣款/)
 assert.match(wxml,/恢复平分/)
 assert.doesNotMatch(wxml,/share-preview/)
})
