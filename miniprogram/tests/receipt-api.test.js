const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const vm=require('node:vm')
const path=require('node:path')

function app() {
  return { globalData: { cloudEnvId: 'test-env', cloudService: 'travel-split-api' } }
}

test('receipt upload refreshes expired JWT once and keeps attachment-only mode and file',async()=>{
 const uploads=[],reads=[],storage={access_token:'old',refresh_token:'refresh'};const module={exports:{}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/api.js'),'utf8'),{
  getApp:app,module,exports:module.exports,
  require:()=>({isLocalTrip:()=>false}),console,Promise,
  wx:{getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,
   cloud:{
    uploadFile:o=>{uploads.push(o);o.success({fileID:'cloud://test-env.bucket/receipt-share/inbox/saved.jpg'})},
    callContainer:o=>{reads.push(o);if(o.path.endsWith('/auth/refresh'))return o.success({statusCode:200,data:{data:{access_token:'fresh',refresh_token:'next'}}});if(o.header.Authorization==='Bearer old')return o.success({statusCode:401,data:{error:{code:'TOKEN_EXPIRED',message:'expired'}}});if(o.path.endsWith('/receipt'))return o.success({statusCode:200,data:{data:{status:'available',file_id:'cloud://test-env.bucket/receipts/view/a/img.jpg'}}});o.success({statusCode:202,data:{data:{id:'saved-job'}}})}
   }},
 })
 const api=module.exports
 assert.equal((await api.uploadReceipt('trip','local-original.jpg',{recognize:false})).id,'saved-job')
 assert.equal(uploads.length,1)
 assert.match(uploads[0].cloudPath,/^receipt-share\/inbox\/[0-9a-f-]{36}\.jpg$/)
 assert.equal(uploads[0].filePath,'local-original.jpg')
 const posts=reads.filter(o=>o.path==='/v1/receipt-jobs/file')
 assert.equal(posts.length,2)
 assert.equal(posts[0].header.Authorization,'Bearer old')
 assert.equal(posts[1].header.Authorization,'Bearer fresh')
 assert.equal(posts[1].header['X-WX-SERVICE'],'travel-split-api')
 assert.equal(posts[1].data.file_id,'cloud://test-env.bucket/receipt-share/inbox/saved.jpg')
 assert.equal(posts[1].data.recognize,false)
 assert.equal((await api.getExpenseReceipt('trip','expense')).status,'available')
})

test('original download uses a member fileID and reports progress',async()=>{
 const files=[],progress=[],reads=[],storage={access_token:'fresh',refresh_token:'refresh'},module={exports:{}}
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/api.js'),'utf8'),{
  getApp:app,module,exports:module.exports,require:()=>({}),console,Promise,
  wx:{getStorageSync:k=>storage[k],setStorageSync:(k,v)=>storage[k]=v,
   cloud:{
    callContainer:o=>{reads.push(o);o.success({statusCode:200,data:{data:{file_id:'cloud://test-env.bucket/receipt-share/view/openid/image.jpg'}}})},
    downloadFile:o=>{files.push(o);o.success({tempFilePath:'/tmp/original.png'});return {onProgressUpdate:cb=>cb({progress:50})}}
   }},
 })
 assert.equal(await module.exports.downloadExpenseReceipt('t','e',p=>progress.push(p.progress)),'/tmp/original.png')
 assert.equal(reads[0].path,'/v1/trips/t/expenses/e/receipt/preview')
 assert.equal(reads[0].header.Authorization,'Bearer fresh')
 assert.equal(files.length,1)
 assert.equal(files[0].fileID,'cloud://test-env.bucket/receipt-share/view/openid/image.jpg')
 assert.ok(progress.includes(50))
})

test('login clears preview cache on an account change, not on token refresh for the same account',async()=>{
 const values={access_token:'old',refresh_token:'refresh','travel:v2:account':'a'},cleared=[],module={exports:{}}
 let account='b'
 const token=()=> 'header.'+Buffer.from(JSON.stringify({sub:account})).toString('base64url')+'.signature'
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../services/api.js'),'utf8'),{
  getApp:app,module,exports:module.exports,console,Promise,
  require:name=>name.includes('offline-trips')?{setAccount:id=>values['travel:v2:account']=id}:{forAccount:id=>cleared.push(id)},
  wx:{getStorageSync:k=>values[k],setStorageSync:(k,v)=>values[k]=v,removeStorageSync:k=>{delete values[k]},base64ToArrayBuffer:s=>Uint8Array.from(Buffer.from(s,'base64')).buffer,
   cloud:{callContainer:o=>o.success({statusCode:200,data:{data:{access_token:token(),refresh_token:'next'}}})}},
 })
 await module.exports.login();await module.exports.login();assert.deepEqual(cleared,['b']);assert.equal(values['travel:v2:account'],'b')
})
