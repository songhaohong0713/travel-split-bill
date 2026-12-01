const api=require('../../services/api')
const ui=require('../../services/ledger-view')
const view=require('../../services/payments-view')
const KEY='profileNickname'

function stored(){try{return wx.getStorageSync(KEY)||''}catch(_){return ''}}

Page({
 data:{nickname:'',draft:'',editing:false,saving:false,error:'',settled:[],loading:true},
 onShow(){this.setData({nickname:stored()})
return this.load()},
 async load(){
  try{
   const [trips,summary]=await Promise.all([api.listTrips(),api.ledgerSummary().catch(()=>({trips:[]}))])
   const details=Object.fromEntries((summary.trips||[]).map(t=>[t.id,t]))
   const settled=trips.map(t=>ui.tripCard(t,details[t.id]||{})).filter(t=>t.state==='settled')
   view.showBadge(view.actionCount(summary))
   this.setData({settled,loading:false})
  }catch(e){this.setData({loading:false,error:e.message||'暂时无法加载，请稍后重试'})}
 },
 edit(){this.setData({editing:true,draft:this.data.nickname,error:''})},
 cancel(){this.setData({editing:false})},
 onDraft(e){this.setData({draft:e.detail.value})},
 async save(){
  const nickname=String(this.data.draft||'').trim()
  if(!nickname)return this.setData({error:'请输入昵称'})
  if(nickname.length>40)return this.setData({error:'昵称最多 40 个字'})
  this.setData({saving:true,error:''})
  try{await api.updateProfile(nickname)
try{wx.setStorageSync(KEY,nickname)}catch(_){/* The name is saved on the server either way. */}
this.setData({nickname,editing:false})}
  catch(e){this.setData({error:e.message||'保存失败，请重试'})}
  finally{this.setData({saving:false})}
 },
 openTrip(e){const trip=this.data.settled.find(t=>t.id===e.currentTarget.dataset.id)
if(trip)wx.navigateTo({url:ui.tripUrl(trip)})},
})
