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
