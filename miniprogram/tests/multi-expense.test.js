const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const f=require('../services/expense-form')

const members=[{id:'me',label:'我'},{id:'lin',label:'小林'},{id:'zhou',label:'阿周'},{id:'mia',label:'Mia',placeholder:true}]
const base={tripId:'t',memberOptions:members,currentMemberId:'me',payer:'me',amount:'6000',currency:'JPY',settlementCurrency:'CNY',referenceRate:'0.0425',splitMode:'even',items:[],adjustments:[],customShares:{},participantIds:['me','lin','zhou']}
const plain=v=>JSON.parse(JSON.stringify(v))

test('an even split among the ticked people is written as exact amounts',()=>{
 const rows=f.previewRows(base)
 assert.deepEqual(rows.map(r=>[r.label,r.originalText,r.convertedText]),[['我','2,000 JPY','≈ 85.00 CNY'],['小林','2,000 JPY','≈ 85.00 CNY'],['阿周','2,000 JPY','≈ 85.00 CNY'],['Mia','不参与','']])
 const payload=f.buildPayload(base),item=payload.expenses[0].items[0]
 assert.deepEqual(payload.participants,['me','lin','zhou'])
 assert.deepEqual(item.allocation_amounts,{me:'2000',lin:'2000',zhou:'2000'})
 assert.deepEqual(Object.keys(item.allocation),['me','lin','zhou'])
 assert.equal(payload.expenses[0].calculation_version,'v2')
})

test('leftover minor units go to the first people, one each',()=>{
 assert.deepEqual(f.previewRows({...base,amount:'1000'}).slice(0,3).map(r=>r.amount),['334','333','333'])
 assert.deepEqual(f.buildPayload({...base,amount:'1000'}).expenses[0].items[0].allocation_amounts,{me:'334',lin:'333',zhou:'333'})
})

test('a payer who does not share is still a participant and owes nothing',()=>{
 const d={...base,payer:'mia'}
 const payload=f.buildPayload(d)
 assert.deepEqual(payload.participants,['me','lin','zhou','mia'])
 assert.deepEqual(payload.expenses[0].items[0].allocation_amounts,{me:'2000',lin:'2000',zhou:'2000'})
 assert.equal(f.previewRows(d)[3].originalText,'不参与')
})

test('custom amounts cover only the ticked people and must add up',()=>{
 const d={...base,splitMode:'custom',splitChanged:true,customShares:{me:'3000',lin:'1500',zhou:'1500'}}
 assert.equal(f.validate(d),'')
 assert.deepEqual(f.buildPayload(d).expenses[0].items[0].allocation_amounts,{lin:'1500',zhou:'1500',me:'3000'})
 assert.match(f.validate({...d,customShares:{me:'3000',lin:'1500',zhou:'1000'}}),/合计/)
 assert.match(f.validate({...base,participantIds:[]}),/至少选择一位/)
})

test('an item assigned to someone makes them take part without joining the even part',()=>{
 const d={...base,splitMode:'items',splitChanged:true,items:[{id:'a',name:'拉面',amount:'3000',owner:'equal'},{id:'b',name:'啤酒',amount:'3000',owner:'mia'}]}
 assert.deepEqual(f.previewRows(d).map(r=>r.amount),['1000','1000','1000','3000'])
 const payload=f.buildPayload(d)
 assert.deepEqual(payload.participants,['me','lin','zhou','mia'])
 assert.deepEqual(plain(payload.expenses[0].items.map(i=>i.allocation_amounts||null)),[{me:'1000',lin:'1000',zhou:'1000'},null])
})

test('editing restores who shared, and two-member trips write what they always wrote',()=>{
 const saved=f.buildPayload(base)
 assert.deepEqual(f.hydrate({id:'r',payload:saved}).participantIds.sort(),['lin','me','zhou'])
 const pair={...base,memberOptions:members.slice(0,2),amount:'400',currency:'CNY',participantIds:undefined}
 const bill=f.buildPayload(pair).expenses[0]
 assert.deepEqual(bill.items[0].allocation,{me:'0.5',lin:'0.5'})
 assert.equal(bill.items[0].allocation_amounts,undefined)
 assert.deepEqual(f.buildPayload(pair).participants,['me','lin'])
})

function loadExpense(){
 let page
 const shown=[]
 const wx={showToast(o){shown.push(o.title)},setNavigationBarTitle(){},getStorageSync(){},setStorageSync(){}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pages/expense/index.js'),'utf8'),{Page(p){page=p},wx,getApp:()=>({globalData:{}}),Date,Promise,setTimeout,clearTimeout,setInterval,clearInterval,console,require(n){if(n.endsWith('/api'))return {};return require(path.join(__dirname,'../services',path.basename(n)))}})
 const p={...page,data:{...structuredClone(page.data),...structuredClone(base)},setData(v){Object.assign(this.data,v)},markDirty(){},shown}
 p.sync({})
 return p
}

test('the page ticks people, keeps at least one, and fills the last custom amount',()=>{
 const p=loadExpense()
 assert.equal(p.data.multiMembers,true)
 assert.equal(p.data.sharerCount,3)
 assert.equal(p.data.shareNote,'3 人平分，小林、阿周各应还你 ≈ 85.00 CNY')
 assert.deepEqual(p.data.faces.map(x=>[x.label,x.shared,x.payer]),[['我',true,true],['小林',true,false],['阿周',true,false],['Mia',false,false]])
 const who=require('../services/multi-bill').people(members.map(m=>({id:m.id,nickname:m.label,is_current:m.id==='me',is_placeholder:!!m.placeholder})),'me')
 assert.deepEqual(p.data.faces.map(x=>x.color),['我','小林','阿周','Mia'].map((_,i)=>who[members[i].id].color))
 assert.equal(p.data.faces[0].color,'#2F5D4E')
 p.toggleSharer({currentTarget:{dataset:{id:'mia'}}})
 assert.equal(p.data.sharerCount,4)
 assert.equal(p.data.faces[3].originalText,'1,500 JPY')
 for(const id of ['mia','zhou','lin'])p.toggleSharer({currentTarget:{dataset:{id}}})
 p.toggleSharer({currentTarget:{dataset:{id:'me'}}})
 assert.equal(p.data.sharerCount,1)
 assert.deepEqual([...p.shown],['至少保留一人'])
 for(const id of ['lin','zhou'])p.toggleSharer({currentTarget:{dataset:{id}}})
 p.onSplit&&p.onSplit({currentTarget:{dataset:{mode:'custom'}}})
 p.onCustomAmount({currentTarget:{dataset:{id:'me'}},detail:{value:'3000'}})
 assert.equal(p.data.customShares.zhou,'1000')
 p.onCustomAmount({currentTarget:{dataset:{id:'lin'}},detail:{value:'1000'}})
 assert.equal(p.data.customShares.zhou,'2000')
 p.pickPayer({currentTarget:{dataset:{id:'lin'}}})
 assert.equal(p.data.faces[1].payer,true)
})

test('a sole sharer who did not pay is named as owing the payer',()=>{
 const p=loadExpense()
 p.toggleSharer({currentTarget:{dataset:{id:'me'}}})
 p.toggleSharer({currentTarget:{dataset:{id:'zhou'}}})
 assert.equal(p.data.sharerCount,1)
 assert.equal(p.data.faces.find(x=>x.id==='lin').originalText,'6,000 JPY')
 assert.equal(p.data.shareNote,'小林承担全部，应还你 ≈ 255.00 CNY')
 assert.doesNotMatch(p.data.shareNote,/我 承担全部|承担全部$/)
 p.toggleSharer({currentTarget:{dataset:{id:'me'}}})
 p.toggleSharer({currentTarget:{dataset:{id:'lin'}}})
 assert.equal(p.data.sharerCount,1)
 assert.equal(p.data.shareNote,'我 承担全部')
})

test('tax listed apart on a saved receipt still counts in the preview',()=>{
 const d={...base,amount:'1100',splitMode:'items',items:[{id:'1',name:'寿司',amount:'1000',raw:{item_id:'1',amount:{currency:'JPY',amount:'1000'},allocation:{me:'0.5',lin:'0.5'},tax_amount:{currency:'JPY',amount:'100'},tax_included:false}}]}
 const rows=f.previewRows(d)
 assert.deepEqual(rows.slice(0,2).map(r=>r.amount),['550','550'])
})
