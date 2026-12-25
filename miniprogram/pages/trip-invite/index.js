const api=require('../../services/api')
const {profileNickname,nameTaken,NICKNAME_NOT_SAVED}=require('../../services/member-labels')
const SAME_NAME='和同行人重名了，换一个名字吧'
function localTime(value){
 const text=String(value || '')
 const date=new Date(/[zZ]|[+-]\d\d:\d\d$/.test(text)?text:text+'Z')
 if(Number.isNaN(date.getTime()))return '有效期暂不可用'
 return `${date.getMonth()+1}月${date.getDate()}日 ${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')} 前有效`
}
Page({
 data:{token:'',invite:null,loading:true,joining:false,error:'',alreadyMember:false,choices:[],choice:'',nickname:'',nameHint:'只用在这段旅行，之后可以改',namePending:false},
 async onLoad(q){this.setData({token:q.token || ''});return this.reload()},
 async reload(){
  if(!this.data.token){this.setData({loading:false,error:'邀请链接无效'});return}
  this.setData({loading:true,error:''})
  try{await api.ensureAuthenticated();const invite=await api.getTripInvite(this.data.token);const placeholders=Array.isArray(invite.placeholders)?invite.placeholders:[]
   // With placeholders on the trip the newcomer says who they are; "new member" is the default.
   const choices=placeholders.length && !invite.already_member?[{id:'',label:'作为新成员加入'},...placeholders.map(m=>({id:m.id,name:m.nickname || '成员',label:'我是 '+(m.nickname || '成员')}))]:[]
   this.setData({invite,expiresText:localTime(invite.expires_at),alreadyMember:!!invite.already_member,choices,choice:choices.some(c=>c.id===this.data.choice)?this.data.choice:'',loading:false})
   this.defaultName()}
  catch(e){this.setData({loading:false,error:e.message || '暂时无法加载邀请，请重试'})}
 },
 enterTrip(){const i=this.data.invite;if(i)wx.redirectTo({url:`/pages/trip-detail/index?tripId=${encodeURIComponent(i.trip_id || i.id)}&name=${encodeURIComponent(i.name || '')}`})},
 pickChoice(e){this.setData({choice:e.currentTarget.dataset.id || '',error:''});this.defaultName()},
 // A claimed member keeps the name the others gave them; a new member starts
 // from the name saved on 「我的」. What the user typed is never replaced.
 defaultName(){
  const who=this.data.choices.find(c=>c.id && c.id===this.data.choice)
  const data={nameHint:who?'沿用同行人给你起的名字，可以改':'只用在这段旅行，之后可以改'}
  if(!this.nameTyped)data.nickname=who?who.name:profileNickname()
  this.setData(data)
 },
 onNickname(e){this.nameTyped=true;this.setData({nickname:e.detail.value,error:''})},
 // The names known before joining: the inviter and the members nobody claimed yet.
 knownNames(who){const i=this.data.invite || {};return [i.inviter_name==='旅行发起人'?'':i.inviter_name,...(Array.isArray(i.placeholders)?i.placeholders:[]).filter(m=>!who || m.id!==who.id).map(m=>m.nickname)]},
 // After joining. A failure never undoes the join: it leaves a hint and the trip opens.
 async saveName(who){
  const nickname=String(this.data.nickname || '').trim(),tripId=(this.data.invite || {}).trip_id || (this.data.invite || {}).id
  if(!nickname || (who && nickname===who.name))return true
  // The full list is only readable now; without it the name is not held back.
  let members=null
  try{members=await api.listTripMembers(tripId)}catch(_){members=null}
  if(members && nameTaken(nickname,members.filter(m=>!m.is_current).map(m=>m.nickname))){this.setData({namePending:true,error:SAME_NAME});return false}
  try{await api.updateTripNickname(tripId,nickname)}
  catch(_){if(wx.showToast)wx.showToast({title:NICKNAME_NOT_SAVED,icon:'none'})}
  return true
 },
 // Joined already, the first name was taken: save another one, or go in without.
 async saveNameAndEnter(){
  if(this.data.joining)return
  this.setData({joining:true,error:''})
  try{if(await this.saveName(null)){this.setData({namePending:false});this.enterTrip()}}
  finally{this.setData({joining:false})}
 },
 skipName(){this.setData({namePending:false,error:''});this.enterTrip()},
 confirmClaim(who){return new Promise(resolve=>wx.showModal({title:`确认你就是「${who.name}」？`,content:`${who.name} 的消费和结清记录会归到你名下。认领后不能撤销。`,confirmText:'确认认领',success:r=>resolve(!!r.confirm),fail:()=>resolve(false)}))},
 async joinTrip(){
  if(this.data.joining || !this.data.token)return
  const who=this.data.choices.find(c=>c.id && c.id===this.data.choice)
  if(nameTaken(this.data.nickname,this.knownNames(who)))return this.setData({error:SAME_NAME})
  if(who && !await this.confirmClaim(who))return
  this.setData({joining:true,error:''})
  try{await api.ensureAuthenticated();if(who)await api.claimPlaceholder(this.data.token,who.id);else await api.acceptTripInvite(this.data.token);this.setData({alreadyMember:true});if(!await this.saveName(who))return;if(wx.showToast)wx.showToast({title:'已加入旅行',icon:'success'});this.enterTrip()}
  catch(e){if(e.code==='ALREADY_A_MEMBER'){this.setData({alreadyMember:true});return}if(e.code==='PLACEHOLDER_UNAVAILABLE'){this.setData({choice:''});await this.reload()}this.setData({error:e.message || '加入失败，请重试'})}
  finally{this.setData({joining:false})}
 },
 onShareAppMessage(){return {title:'邀请你一起记旅行账',path:'/pages/trip-invite/index?token='+encodeURIComponent(this.data.token)}},
})
module.exports={localTime}
