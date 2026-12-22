const test=require('node:test')
const assert=require('node:assert/strict')
const f=require('../services/expense-form')
const members=[{id:'a',label:'鸡'},{id:'b',label:'驴'},{id:'c',label:'羊'}]
const base={tripId:'t',currency:'JPY',settlementCurrency:'JPY',payer:'a',memberOptions:members,splitMode:'custom',items:[],adjustments:[]}
const line=data=>{assert.equal(f.validate(data),'');return f.buildPayload(data).expenses[0].items[0]}
const SCALE=BigInt('1000000000000000000')
const scaled=share=>{assert.match(share,/^\d\.\d{18}$/);return BigInt(share.replace('.',''))}

test('a payer without a share leaves valid shares that total one',()=>{
 for(let b=0;b<60;b++)for(let c=b?0:1;c<60;c++){
  const item=line({...base,amount:String(b+c),participantIds:['b','c'],customShares:{b:String(b),c:String(c)}})
  const shares=Object.fromEntries(Object.entries(item.allocation).map(([id,s])=>[id,scaled(s)]))
  assert.equal(shares.a,BigInt(0));assert.equal(shares.a+shares.b+shares.c,SCALE)
  if(!b)assert.equal(shares.b,BigInt(0));if(!c)assert.equal(shares.c,BigInt(0))
  assert.deepEqual(item.allocation_amounts,{b:String(b),c:String(c),a:'0'})
 }
})

test('a payer who shares still takes the rounding remainder',()=>{
 const item=line({...base,amount:'3',customShares:{a:'1',b:'1',c:'1'}})
 assert.deepEqual(item.allocation,{a:'0.333333333333333332',b:'0.333333333333333334',c:'0.333333333333333334'})
})

function spread(amounts,shares,extra={}){
 const total=amounts.reduce((a,b)=>a+b,0)
 const data={...base,amount:String(total),customShares:Object.fromEntries(Object.entries(shares).map(([id,v])=>[id,String(v)])),items:amounts.map((a,i)=>({id:'i'+i,name:'x',amount:String(a),owner:'equal'})),...extra}
 assert.equal(f.validate(data),'')
 return f.buildPayload(data).expenses[0].items
}
function checkLines(amounts,shares){
 const items=spread(amounts,shares),totals={}
 items.forEach((item,i)=>{
  const parts=Object.entries(item.allocation_amounts).map(([id,v])=>[id,Number(v)])
  assert.ok(parts.every(([,v])=>v>=0),JSON.stringify([amounts,shares,item.allocation_amounts]))
  assert.equal(parts.reduce((n,[,v])=>n+v,0),amounts[i])
  parts.forEach(([id,v])=>{totals[id]=(totals[id]||0)+v})
 })
 assert.deepEqual(totals,shares)
}

test('several lines never give a payer without a share an amount',()=>{
 const items=spread([1,2],{a:0,b:1,c:2},{participantIds:['b','c']})
 for(const item of items)assert.equal(item.allocation_amounts.a,'0')
 for(let x=1;x<12;x++)for(let y=1;y<12;y++)for(let b=0;b<=x+y;b++)checkLines([x,y],{a:0,b,c:x+y-b})
})

test('several lines add up for any custom split',()=>{
 let seed=7;const next=n=>{seed=(seed+0x6D2B79F5)|0;let t=Math.imul(seed^(seed>>>15),1|seed);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)%n}
 for(let k=0;k<3000;k++){
  const amounts=Array.from({length:1+next(5)},()=>1+next(400)),total=amounts.reduce((a,b)=>a+b,0)
  const b=next(total+1),c=next(total-b+1)
  checkLines(amounts,{a:total-b-c,b,c})
 }
})
