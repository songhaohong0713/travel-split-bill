const api=require('../../services/api')
function localTime(value){
 const text=String(value || '')
 const date=new Date(/[zZ]|[+-]\d\d:\d\d$/.test(text)?text:text+'Z')
 if(Number.isNaN(date.getTime()))return '有效期暂不可用'
 return `${date.getMonth()+1}月${date.getDate()}日 ${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')} 前有效`
}
Page({
 data:{token:'',invite:null,loading:true,joining:false,error:'',alreadyMember:false,choices:[],choice:'',myTripName:''},
 async onLoad(q){let myTripName='';try{myTripName=wx.getStorageSync && wx.getStorageSync('profileNickname') || ''}catch(_){}this.setData({token:q.token || '',myTripName});return this.reload()},
 async reload(){
  if(!this.data.token){this.setData({loading:false,error:'邀请链接无效'});return}
  this.setData({loading:true,error:''})
  try{await api.ensureAuthenticated();const invite=await api.getTripInvite(this.data.token);const placeholders=Array.isArray(invite.placeholders)?invite.placeholders:[]
   // With placeholders on the trip the newcomer says who they are; "new member" is the default.
   const choices=placeholders.length && !invite.already_member?[{id:'',label:'作为新成员加入'},...placeholders.map(m=>({id:m.id,name:m.nickname || '成员',label:'我是 '+(m.nickname || '成员')}))]:[]
   this.setData({invite,expiresText:localTime(invite.expires_at),alreadyMember:!!invite.already_member,choices,choice:choices.some(c=>c.id===this.data.choice)?this.data.choice:'',loading:false})}
  catch(e){this.setData({loading:false,error:e.message || '暂时无法加载邀请，请重试'})}
 },
 enterTrip(){const i=this.data.invite;if(i)wx.redirectTo({url:`/pages/trip-detail/index?tripId=${encodeURIComponent(i.trip_id || i.id)}&name=${encodeURIComponent(i.name || '')}`})},
 pickChoice(e){this.setData({choice:e.currentTarget.dataset.id || '',error:''})},
 onMyTripName(e){this.setData({myTripName:e.detail.value})},
 confirmClaim(who){return new Promise(resolve=>wx.showModal({title:`确认你就是「${who.name}」？`,content:`${who.name} 的消费和结清记录会归到你名下。认领后不能撤销。`,confirmText:'确认认领',success:r=>resolve(!!r.confirm),fail:()=>resolve(false)}))},
 async joinTrip(){
  if(this.data.joining || !this.data.token)return
  const who=this.data.choices.find(c=>c.id && c.id===this.data.choice)
  if(who && !await this.confirmClaim(who))return
  const myTripName=String(this.data.myTripName||'').trim()
  if(!myTripName){this.setData({error:'请填写你在这段旅行里叫什么'});return}
  this.setData({joining:true,error:''})
  try{await api.ensureAuthenticated();if(who)await api.claimPlaceholder(this.data.token,who.id);else await api.acceptTripInvite(this.data.token);const tripId=(this.data.invite && (this.data.invite.trip_id || this.data.invite.id)) || '';if(tripId && typeof api.updateTripNickname==='function'){try{await api.updateTripNickname(tripId,myTripName)}catch(_){}}this.setData({alreadyMember:true});if(wx.showToast)wx.showToast({title:'已加入旅行',icon:'success'});this.enterTrip()}
  catch(e){if(e.code==='ALREADY_A_MEMBER'){this.setData({alreadyMember:true});return}if(e.code==='PLACEHOLDER_UNAVAILABLE'){this.setData({choice:''});await this.reload()}this.setData({error:e.message || '加入失败，请重试'})}
  finally{this.setData({joining:false})}
 },
 onShareAppMessage(){return {title:'邀请你一起记旅行账',path:'/pages/trip-invite/index?token='+encodeURIComponent(this.data.token)}},
})
module.exports={localTime}
