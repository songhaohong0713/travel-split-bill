// Stage 4 of the 12/25 polish: the nickname of each trip, asked when a trip is
// created or joined. Saving it must never cost the trip or the membership.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path')
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8')
const plain=v=>JSON.parse(JSON.stringify(v))
const NOT_SAVED='昵称没有保存，可在管理里修改'

function createPage({api,local=false,stored=''}){
 const calls=[]
 const wx={getStorageSync:k=>k==='profileNickname'?stored:'',showModal(o){o.success({confirm:true})},redirectTo(o){calls.push(o.url)},showToast(){}}
 const offline={listCachedTrips:()=>[],isLocalTrip:()=>local}
 const m={exports:{}}
 vm.runInNewContext(read('services/ledger-view.js'),{module:m,wx,Date,Promise,require(n){return n==='./api'?api:n==='./offline-trips'?offline:require('../services/'+n.slice(2))}})
 const labels={exports:{}}
 vm.runInNewContext(read('services/member-labels.js'),{module:labels,wx})
 let definition
 vm.runInNewContext(read('pages/trip-create/index.js'),{Page(d){definition=d},require(n){return n.endsWith('/ledger-view')?m.exports:n.endsWith('/member-labels')?labels.exports:n.endsWith('/money')?require('../services/money'):api},wx,Promise})
 return {...definition,data:plain(definition.data),setData(v){Object.assign(this.data,v)},calls}
}
function createApi(overrides={}){
 const api={created:0,named:[],listTrips:async()=>[],createTrip:async(name)=>{api.created++;return {id:'t1',name,default_currency:'CNY'}},updateTripDates:async()=>{},updateTripNickname:async(id,name)=>{api.named.push([id,name])},...overrides}
 return api
}

test('a new trip asks for a nickname, starting from the one saved on 我的',async()=>{
 const api=createApi()
 const p=createPage({api,stored:'卢'})
 p.onLoad()
 assert.equal(p.data.nickname,'卢')
 p.onName({detail:{value:'202701 深圳'}});p.onNickname({detail:{value:' 阿卢 '}})
 await p.createTrip()
 assert.deepEqual([api.created,api.named],[1,[['t1','阿卢']]])
 assert.equal(p.calls.length,1);assert.doesNotMatch(p.calls[0],/nicknameFailed/)
 const wxml=read('pages/trip-create/index.wxml')
 assert.match(wxml,/你在这段旅行里叫什么/);assert.match(wxml,/只用在这段旅行，之后可以改/)
})

test('the nickname can be skipped: nothing is saved and nothing is hinted',async()=>{
 const api=createApi()
 const p=createPage({api})
 p.onLoad();assert.equal(p.data.nickname,'')
 p.onName({detail:{value:'东京'}})
 await p.createTrip()
 assert.deepEqual([api.created,api.named.length],[1,0]);assert.doesNotMatch(p.calls[0],/nicknameFailed/)
})

test('a nickname that fails to save still opens the trip, and the trip is created once',async()=>{
 const api=createApi({updateTripNickname:async()=>{throw {message:'网络开小差了'}}})
 const p=createPage({api,stored:'卢'})
 p.onLoad();p.onName({detail:{value:'东京'}})
 await p.createTrip()
 assert.equal(api.created,1);assert.equal(p.data.error,'')
 assert.equal(p.calls.length,1);assert.match(p.calls[0],/tripId=t1/);assert.match(p.calls[0],/nicknameFailed=1/)
 // A second tap goes back to the same trip instead of creating another.
 await p.createTrip()
 assert.equal(api.created,1)
 assert.match(read('pages/trip-detail/index.js'),/q\.nicknameFailed\)wx\.showToast\(\{title:NICKNAME_NOT_SAVED/)
 assert.equal(require('../services/member-labels').NICKNAME_NOT_SAVED,NOT_SAVED)
})

test('a trip made offline skips the nickname and says so',async()=>{
 const api=createApi()
 const p=createPage({api,local:true,stored:'卢'})
 p.onLoad();p.onName({detail:{value:'东京'}})
 await p.createTrip()
 assert.deepEqual([api.created,api.named.length],[1,0]);assert.match(p.calls[0],/nicknameFailed=1/)
})

function invitePage(api,{stored='',wx={}}={}){
 const calls=[]
 const host={getStorageSync:k=>k==='profileNickname'?stored:'',showToast(o){calls.push(['toast',o.title])},redirectTo(o){calls.push(['go',o.url])},showModal(o){o.success({confirm:true})},...wx}
 const labels={exports:{}}
 vm.runInNewContext(read('services/member-labels.js'),{module:labels,wx:host})
 let definition
 vm.runInNewContext(read('pages/trip-invite/index.js'),{Page(v){definition=v},require(n){return n.endsWith('/member-labels')?labels.exports:api},wx:host,Promise,module:{exports:{}}})
 return {...definition,data:{...definition.data},setData(v){this.data={...this.data,...v}},calls}
}
function inviteApi(overrides={}){
 const api={calls:[],ensureAuthenticated:async()=>{},
  getTripInvite:async()=>({trip_id:'t',name:'测试',already_member:false,inviter_name:'驴',expires_at:'2027-01-01T05:30:00Z',placeholders:[{id:'p',nickname:'鸡'}]}),
  acceptTripInvite:async()=>{api.calls.push(['accept'])},claimPlaceholder:async(token,id)=>{api.calls.push(['claim',id])},
  listTripMembers:async()=>[{id:'lv',nickname:'驴'},{id:'p',nickname:'鸡',is_placeholder:true},{id:'me',is_current:true}],
  updateTripNickname:async(id,name)=>{api.calls.push(['name',id,name])},...overrides}
 return api
}

test('joining asks for a nickname and saves it after the join',async()=>{
 const api=inviteApi()
 const p=invitePage(api,{stored:'卢'})
 await p.onLoad({token:'tok'})
 assert.deepEqual([p.data.nickname,p.data.nameHint],['卢','只用在这段旅行，之后可以改'])
 await p.joinTrip()
 assert.deepEqual(api.calls,[['accept'],['name','t','卢']])
 assert.equal(p.calls.filter(c=>c[0]==='go').length,1)
})

test('claiming a member starts from the name the others gave, and keeps what was typed',async()=>{
 const api=inviteApi()
 const p=invitePage(api,{stored:'卢'})
 await p.onLoad({token:'tok'})
 p.pickChoice({currentTarget:{dataset:{id:'p'}}})
 assert.deepEqual([p.data.nickname,p.data.nameHint],['鸡','沿用同行人给你起的名字，可以改'])
 await p.joinTrip()
 // The name is already theirs: nothing more to save.
 assert.deepEqual(api.calls,[['claim','p']])
 const typed=invitePage(inviteApi(),{stored:'卢'})
 await typed.onLoad({token:'tok'})
 typed.onNickname({detail:{value:'小鸡'}});typed.pickChoice({currentTarget:{dataset:{id:'p'}}})
 assert.equal(typed.data.nickname,'小鸡')
})

test('a name someone on the trip already uses is held back before joining',async()=>{
 const api=inviteApi()
 const p=invitePage(api,{stored:'驴'})
 await p.onLoad({token:'tok'})
 await p.joinTrip()
 assert.deepEqual(api.calls,[]);assert.equal(p.data.error,'和同行人重名了，换一个名字吧')
 p.onNickname({detail:{value:'卢'}});await p.joinTrip()
 assert.deepEqual(api.calls,[['accept'],['name','t','卢']])
})

test('a clash only visible after joining keeps the membership and asks for another name',async()=>{
 const api=inviteApi({listTripMembers:async()=>[{id:'lv',nickname:'驴'},{id:'x',nickname:'卢'},{id:'me',is_current:true}]})
 const p=invitePage(api,{stored:'卢'})
 await p.onLoad({token:'tok'})
 await p.joinTrip()
 assert.deepEqual(api.calls,[['accept']])
 assert.deepEqual([p.data.alreadyMember,p.data.namePending,p.data.error],[true,true,'和同行人重名了，换一个名字吧'])
 assert.equal(p.calls.filter(c=>c[0]==='go').length,0)
 p.onNickname({detail:{value:'阿卢'}});await p.saveNameAndEnter()
 assert.deepEqual(api.calls,[['accept'],['name','t','阿卢']]);assert.equal(p.calls.filter(c=>c[0]==='go').length,1)
})

test('joining survives a member list that cannot be read and a nickname that cannot be saved',async()=>{
 const api=inviteApi({listTripMembers:async()=>{throw {message:'timeout'}},updateTripNickname:async()=>{api.calls.push(['name-failed']);throw {message:'timeout'}}})
 const p=invitePage(api,{stored:'卢'})
 await p.onLoad({token:'tok'})
 await p.joinTrip()
 // Joined once, the hint shown, and the trip opened.
 assert.deepEqual(api.calls,[['accept'],['name-failed']])
 assert.deepEqual(p.calls.map(c=>c[0]==='toast'?c[1]:c[0]),[NOT_SAVED,'已加入旅行','go'])
 assert.deepEqual([p.data.alreadyMember,p.data.error],[true,''])
})

test('the member list names the viewer, and a selected option has the light green border',()=>{
 assert.match(read('pages/trip-detail/index.js'),/String\(m\.nickname\)\.trim\(\)\+' · 我':'我'\)/)
 assert.match(read('styles/tokens.wxss'),/--brand-green-selected: #9DBDB0;/)
 for(const file of ['pages/trip-create/index.wxss','pages/trip-detail/index.wxss','pages/trip-invite/index.wxss'])assert.match(read(file),/\.on\{border-color:var\(--brand-green-selected\);background:var\(--brand-green-subtle\)\}/)
 const labels=require('../services/member-labels')
 assert.equal(labels.nameTaken(' 驴 ',['驴','鸡']),true);assert.equal(labels.nameTaken('卢',['驴','']),false);assert.equal(labels.nameTaken('',['']),false)
 // A longer name is written out under the avatar; a single character is not repeated.
 const bill=require('../services/multi-bill')
 const who=bill.people([{id:'me',nickname:'卢',is_current:true},{id:'a',nickname:'阿May'}],'me')
 assert.deepEqual([who.me.long,who.a.long,who.a.initial],[false,true,'阿'])
})
