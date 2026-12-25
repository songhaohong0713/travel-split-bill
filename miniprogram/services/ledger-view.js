function today() { const d=new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }
function inProgress(trip, now=today()) {
  return Boolean(trip.start_date && trip.end_date && trip.start_date<=now && trip.end_date>=now)
}
function money() { return require('./money') }
function symbol(currency) { return currency==='CNY'?'¥':'' }
function greeting(now=new Date()){const h=now.getHours();return h<11?'早上好':h<13?'中午好':h<18?'下午好':'晚上好'}
function dateTitle(value,now=today()) { const d=new Date(value+'T12:00:00'); return (String(value).slice(0,4)!==String(now).slice(0,4)?d.getFullYear()+'年':'')+(d.getMonth()+1)+'月'+d.getDate()+'日 周'+'日一二三四五六'[d.getDay()] }
function tripCard(trip, detail={}, now=today()) {
  const dates=trip.start_date ? trip.start_date.slice(5).replace('-','/')+(trip.end_date?'–'+trip.end_date.slice(5).replace('-','/'):'') : ''
  const pending=(detail.pending || []).filter(p=>!p.offset_only && Number(p.amount)>0)
  const durationDays=trip.start_date && trip.end_date ? Math.max(1,Math.floor((Date.parse(trip.end_date)-Date.parse(trip.start_date))/86400000)+1) : Number(detail.day_count || 0)
  const state=Number(trip.member_count || 1)<2?'invite':detail._unverified?'unknown':detail.incomplete?'invalid':pending.length?'pending':detail.has_recording?'recording':Number(detail.day_count || 0)>0 || detail.latest_expense_date?'settled':'empty'
  const members=trip.members || detail.members || []
  const pay=require('./payment-status')
  const names=pay.namesFromMembers(members)
  const currentId=pay.currentMemberId(members)
  const companion=detail.companion_name || trip.companion_name || '同行人'
  if(!Object.keys(names).length){
    for(const p of pending){
      if(p.from_participant_id && p.direction==='receivable') names[String(p.from_participant_id)]=companion
      if(p.to_participant_id && p.direction==='payable') names[String(p.to_participant_id)]=companion
    }
  }
  const inferredCurrent=currentId || (pending[0] && (pending[0].direction==='payable'?pending[0].from_participant_id:pending[0].direction==='receivable'?pending[0].to_participant_id:'')) || ''
  const homeStatus=pending.length?pay.aggregateStatus(pending,{currentId:inferredCurrent,names}):{label:'',tone:''}
  return {...trip,...detail,durationDays,avatar:Array.from((trip.name || '').replace(/^[\d\s/_·-]+/,'') || '旅')[0],state,subtitle:[dates,trip.member_count>2?trip.member_count+' 人':trip.member_count>1?'我和'+(detail.companion_name || trip.companion_name || '同行人'):(durationDays?durationDays+' 天':'只有你一人')].filter(Boolean).join(' · '),statusText:state==='unknown'?'同步中':state==='invite'?'去邀请':state==='invalid'?'需补全':pending.length?pending.map(p=>money().formatMoney(p.currency,p.amount)).join(' / '):state==='recording'?pay.recordingLabel(detail.latest_expense_date>now?detail.latest_expense_date:now,{today:now,trip}):state==='empty'?'还没有消费':'已结清',statusNote:state==='invite'?'只有你一人':pending.length?(homeStatus.label || pay.LABELS.other):state==='settled' && detail.settled_at?detail.settled_at.slice(5,10).replace('-','/')+' 结清':'',statusTone:homeStatus.tone || '',hasPending:pending.length>0,direction:pending[0]?.direction || '',ongoing:inProgress(trip,now)}
}
function sortTrips(cards, sort='date', hideSettled=false) {
  return cards.filter(t=>!hideSettled || t.state!=='settled').slice().sort((a,b)=>{
    if(sort==='pending' && a.hasPending!==b.hasPending)return a.hasPending?-1:1
    const key=sort==='recent'?'latest_expense_date':'start_date'
    return String(b[key] || b.created_at || '').localeCompare(String(a[key] || a.created_at || ''))
  })
}
// The green card on the home page for the trip happening now (Figma 06).
function featuredTrip(card, records=[], now=today()) {
  const members=card.members || [], currentId=(members.find(m=>m.is_current) || {}).id
  const faces=require('./multi-bill').people(members,currentId)
  const avatars=Object.values(faces).sort((a,b)=>Number(b.current)-Number(a.current)).slice(0,4).map(p=>({id:p.id,initial:p.initial,color:p.current?'#FFFFFF':p.color,text:p.current?'#2F5D4E':'#FFFFFF'}))
  const day=card.start_date?Math.floor((Date.parse(now)-Date.parse(card.start_date))/86400000)+1:0
  const todays=records.filter(r=>r.occurred_at===now)
  const sum=(direction)=>{const rows=(card.pending || []).filter(p=>p.direction===direction);const byCurrency={};for(const p of rows)(byCurrency[p.currency] ||= []).push(p.amount);return Object.entries(byCurrency).map(([c,v])=>money().formatMoney(c,money().sum(v,c))).join(' / ')}
  const receivable=sum('receivable'), payable=sum('payable')
  const waitsForEnd=card.settlement_cadence==='trip' && card.end_date && now<=card.end_date
  return {
    id:card.id,
    name:card.name,
    dayPill:day>0?'第 '+day+' 天':'进行中',
    info:[card.start_date?card.start_date.slice(5).replace('-','/')+(card.end_date?'–'+card.end_date.slice(5).replace('-','/'):''):'',(card.member_count || members.length || 1)+' 人',card.settlement_cadence==='trip'?'整趟结':'每天结'].filter(Boolean).join(' · '),
    avatars,
    todayText:todays.length?todays.length+' 笔 · '+expenseTotals(todays,card.default_currency || 'CNY').original:'还没有记账',
    balanceLabel:card.statusNote && card.hasPending?card.statusNote:receivable?require('./payment-status').LABELS.receivable:payable?require('./payment-status').LABELS.payable:'结清',
    balanceText:receivable || payable || (waitsForEnd?card.end_date.slice(5).replace('-','/')+' 后可结清':card.state==='recording' || card.state==='empty'?'暂无待结清':'已结清'),
  }
}
function tripUrl(trip, extra='') { return `/pages/trip-detail/index?tripId=${encodeURIComponent(trip.id)}&name=${encodeURIComponent(trip.name)}&currency=${trip.default_currency}&isOwner=${trip.is_owner ? '1':'0'}${extra}` }
function confirm(content,title='请确认') { return new Promise(resolve=>wx.showModal({title,content,success:r=>resolve(r.confirm),fail:()=>resolve(false)})) }
function newExpense(trip) {
  wx.showActionSheet({itemList:['拍小票','手动输入'],success:({tapIndex})=>{
    const url=`/pages/expense/index?tripId=${encodeURIComponent(trip.id)}&currency=${trip.default_currency}`
    if(tapIndex===1) return wx.navigateTo({url})
    wx.chooseMedia({count:1,mediaType:['image'],sourceType:['camera','album'],success:({tempFiles})=>{
      getApp().globalData.pendingReceiptPath=tempFiles[0].tempFilePath
      wx.navigateTo({url})
    }})
  }})
}
function addAmounts(values,currency='CNY') { return money().sum(values,currency) }
function expenseTotals(records, currency='CNY', labels={}) {
  const views=records.map(r=>money().expenseView(r,currency,labels)), groups={},settlements={}
  for(const view of views){
    for(const [c,value] of Object.entries(view.originalTotals || {[view.currency]:view.originalAmount}))(groups[c] ||= []).push(value)
    for(const [c,value] of Object.entries(view.settlementTotals || {[view.settlementCurrency]:view.settlementAmount}))(settlements[c] ||= []).push(value)
  }
  const text=values=>Object.entries(values).map(([c,amounts])=>money().formatMoney(c,addAmounts(amounts,c))).join(' + ')
  return {count:views.length,views,original:text(groups),settlement:views.some(v=>v.incomplete)?'汇率待补全':text(settlements) || money().formatMoney(currency,'0')}
}
function originalTotals(records) { return expenseTotals(records).original }
function scopePayment(payment,dates,members){
 const selected=(payment.allocations || []).filter(a=>dates.includes(a.date));
 if(selected.length===(payment.allocations || []).length)return {...payment,combined:false};
 const signed=money().units(money().sum(selected.map(a=>a.amount),payment.currency),payment.currency),ids=members.slice().sort();
 return {...payment,amount:money().fromUnits(signed<BigInt(0)?-signed:signed,payment.currency),from_participant_id:signed>=BigInt(0)?ids[1]:ids[0],to_participant_id:signed>=BigInt(0)?ids[0]:ids[1],combined:true};
}
function dayPayment(payment,date,members) {
  if(!date)return payment
  const allocation=(payment.allocations || []).find(a=>a.date===date)
  if(!allocation)return payment
  const signed=money().units(allocation.amount,payment.currency), ids=members.slice().sort()
  return {...payment,amount:money().fromUnits(signed<BigInt(0)?-signed:signed,payment.currency),from_participant_id:signed>=0?ids[1]:ids[0],to_participant_id:signed>=0?ids[0]:ids[1],combined:(payment.allocations || []).length>1}
}
async function createTrip(){
    const api=require('./api')
    const ui=module.exports
    if(this.data.creating)return
    const name=this.data.name.trim();if(this.lastCreateName!==name || this.lastCreateCurrency!==this.data.currency){this.createdTrip=null;this.createRequestId=null;this.lastCreateName=name;this.lastCreateCurrency=this.data.currency}
    if(!name)return this.setData({error:'请输入旅行名称'})
    // A whole-trip settlement waits for the end date, so it is sent with the trip.
    const wholeTrip=this.data.cadence==='trip'
    if(wholeTrip && !this.data.endDate)return this.setData({error:'整趟结需要先选好出行日期（含结束日期）'})
    const extra=wholeTrip?{settlement_cadence:'trip',start_date:this.data.startDate || null,end_date:this.data.endDate}:undefined
    this.setData({creating:true,error:''})
    try{
      // Creation is also available offline.
      let trips
      try { trips=await api.listTrips() } catch(e) { trips=require('./offline-trips').listCachedTrips() }
      if(trips.some(t=>t.name.trim()===name) && !await ui.confirm('已有同名旅行，仍要创建吗？','同名旅行'))return
      const trip=this.createdTrip || await api.createTrip(name,this.data.currency,this.createRequestId || (this.createRequestId='xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16)})),...(extra?[extra]:[]))
      // From here on the trip exists: nothing below may create it again.
      this.createdTrip=trip
      let dateFailed=false
      if(!extra && (this.data.startDate || this.data.endDate)){
        try{await api.updateTripDates(trip.id,{start_date:this.data.startDate || null,end_date:this.data.endDate || null})}
        catch(e){dateFailed=true}
      }
      // The nickname is saved after the trip. A failure, or a trip made
      // offline, only leaves a hint: the trip is still opened.
      const nickname=String(this.data.nickname || '').trim()
      let nicknameFailed=false
      if(nickname){
        if(require('./offline-trips').isLocalTrip(trip.id))nicknameFailed=true
        else try{await api.updateTripNickname(trip.id,nickname)}catch(e){nicknameFailed=true}
      }
      wx.redirectTo({url:ui.tripUrl({...trip,name,is_owner:true},'&inviteGuide=1'+(dateFailed?'&dateFailed=1':'')+(nicknameFailed?'&nicknameFailed=1':''))})
    }catch(e){this.setData({error:e.message || '创建失败，请重试'})}
    finally{this.setData({creating:false})}
  }
// One dialog per page at a time: a second tap before it opens is ignored.
async function confirmOnce(page,content,title){if(page.asking)return false;page.asking=true;try{return await confirm(content,title)}finally{page.asking=false}}
module.exports={confirmOnce,featuredTrip,scopePayment,greeting,expenseTotals,addAmounts,createTrip,sortTrips,today,inProgress,symbol,dateTitle,tripCard,tripUrl,confirm,newExpense,originalTotals,dayPayment}
