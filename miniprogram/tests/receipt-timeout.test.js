const test=require('node:test')
const assert=require('node:assert/strict')

function pageHarness(overrides={}){
 const apiPath=require.resolve('../services/api'),saved=require.cache[apiPath]
 require.cache[apiPath]={id:apiPath,filename:apiPath,loaded:true,exports:overrides}
 let config
 global.Page=p=>{config=p};global.getApp=()=>({globalData:{}});global.wx={}
 delete require.cache[require.resolve('../pages/expense/index')];require('../pages/expense/index')
 config.data={...config.data,tripId:'t',amount:'',currency:'CNY',settlementCurrency:'CNY',payer:'a',memberOptions:[{id:'a',label:'我'},{id:'b',label:'同行人'}],occurredAt:'2026-12-22',loading:false}
 config.setData=function(p){Object.assign(this.data,p)}
 if(saved)require.cache[apiPath]=saved;else delete require.cache[apiPath]
 return config
}
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve()}
async function seconds(t,n){for(let i=0;i<n*2;i++){t.mock.timers.tick(500);await flush()}}
const done={status:'needs_review',candidates:[{amount:'999',currency:'CNY'}]}

test('polling stops after two minutes and keeps the stored receipt',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 let polls=0;const p=pageHarness({uploadReceipt:async()=>({id:'job'}),getReceiptJob:async()=>{polls++;return {status:'processing'}}})
 p.startOcr('receipt.jpg');await flush()
 await seconds(t,119);assert.equal(p.data.reading,true)
 await seconds(t,1);assert.equal(p.data.reading,false);assert.match(p.data.ocrStatus,/识别超时/)
 assert.equal(p.data.receiptJobId,'job');assert.equal(p.data.receiptPath,'receipt.jpg');assert.equal(p.data.ocrRetryable,true)
 const before=polls;await seconds(t,30);assert.equal(polls,before)
})

test('a request that never answers still times out, and a late answer changes nothing',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 let answer;const p=pageHarness({uploadReceipt:async()=>({id:'job'}),getReceiptJob:()=>new Promise(r=>{answer=r})})
 p.startOcr('receipt.jpg');await flush();await seconds(t,120);assert.equal(p.data.reading,false)
 p.sync({amount:'500'});answer(done);await flush()
 assert.equal(p.data.amount,'500');assert.match(p.data.ocrStatus,/识别超时/)
})

test('retry uses a result that arrived meanwhile without uploading again',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 let uploads=0;const p=pageHarness({uploadReceipt:async()=>({id:'job'+ ++uploads}),getReceiptJob:async()=>done})
 p.refreshRate=()=>{};p.setData({receiptPath:'receipt.jpg',receiptJobId:'job',ocrRetryable:true})
 await p.retryOcr();assert.equal(uploads,0);assert.equal(p.data.amount,'999.00');assert.equal(p.data.reading,false);assert.equal(p.data.ocrRetryable,false)
})

test('retry of an unfinished job uploads again with a fresh time limit',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 let uploads=0;const p=pageHarness({uploadReceipt:async()=>({id:'job'+ ++uploads}),getReceiptJob:async()=>({status:'processing'})})
 p.startOcr('receipt.jpg');await flush();await seconds(t,120);assert.equal(p.data.reading,false)
 p.retryOcr();await flush();assert.equal(uploads,2);assert.equal(p.data.receiptJobId,'job2')
 await seconds(t,119);assert.equal(p.data.reading,true);await seconds(t,1);assert.equal(p.data.reading,false)
})

test('a failed retry upload keeps the receipt that was already stored',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 const p=pageHarness({uploadReceipt:async()=>{throw {message:'网络断开'}},getReceiptJob:async()=>({status:'failed'})})
 p.setData({receiptPath:'receipt.jpg',receiptJobId:'job',ocrRetryable:true})
 await p.retryOcr();assert.equal(p.data.receiptJobId,'job');assert.equal(p.data.receiptStatus,'available')
 assert.equal(p.data.receiptError,'网络断开');assert.equal(p.data.ocrRetryable,true);assert.equal(p.data.reading,false)
})

test('leaving the page stops every timer',async t=>{
 t.mock.timers.enable({apis:['setInterval','setTimeout','Date']})
 let polls=0;const p=pageHarness({uploadReceipt:async()=>({id:'job'}),getReceiptJob:async()=>{polls++;return {status:'queued'}}})
 p.startOcr('receipt.jpg');await flush();p.onUnload();const before=polls,status=p.data.ocrStatus
 await seconds(t,130);assert.equal(polls,before);assert.equal(p.data.ocrStatus,status)
})
