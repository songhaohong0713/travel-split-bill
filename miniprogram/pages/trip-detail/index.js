const api=require('../../services/api')
const ui=require('../../services/ledger-view')
const money=require('../../services/money')
const offline=require('../../services/offline-trips')
const timezoneOptions=Array.from({length:105},(_,i)=>{const offset=720-i*15,minutes=Math.abs(offset);return {offset,label:'UTC'+(offset<=0?'+':'-')+String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0')}})
function timezoneLabel(offset){
  if(offset==null || Number(offset)===480)return '北京时间（UTC+8）'
  const found=timezoneOptions.find(t=>t.offset===Number(offset))
  return found?found.label:'北京时间（UTC+8）'
}
function viewerMoney(payments,currentId,side){
  const active=(payments || []).filter(p=>!p.revoked_at && p.from_participant_id && String(p[side])===String(currentId))
  if(!active.length)return ''
  const byCurrency={}
  for(const p of active)(byCurrency[p.currency] ||= []).push(p.amount)
  return Object.entries(byCurrency).map(([c,amounts])=>money.formatMoney(c,money.sum(amounts,c))).join(' / ')
}
function finishedSubtitle(payments,currentId){
  const paid=viewerMoney(payments,currentId,'from_participant_id')
  const received=viewerMoney(payments,currentId,'to_participant_id')
  if(paid && received)return `你已付 ${paid} · 已收 ${received}`
  if(paid)return `你已付 ${paid}`
  if(received)return `你已收 ${received}`
  return '你在这段旅行不用转账'
}
function tripOngoing(trip, now=ui.today()){
  if(trip.end_date)return trip.end_date>=now && (!trip.start_date || trip.start_date<=now)
  if(trip.start_date)return trip.start_date<=now
  return true
}
// "12/19、12/20 两天合并计算"; more than three days are given as a range.
function mergedDays(dates){
  const days=dates.slice().sort(),short=days.map(d=>d.slice(5).replace('-','/'))
  if(days.length<2)return ''
  return days.length>3?`${short[0]}–${short[days.length-1]} 共 ${days.length} 天合并计算`:`${short.join('、')} ${days.length===2?'两':days.length+' '}天合并计算`
}
// When the days still being recorded can be settled: the earliest of them.
function settleNote(days,trip,today){
  const recording=(days || []).filter(d=>d.status==='recording').map(d=>d.date).sort()
  if(!recording.length)return ''
  const when=paymentStatus.settleDay(recording[0],{today,trip})
  return when.afterTrip?'旅行结束后':paymentStatus.settleDayText(when)
}
// What the viewer would pay or receive right now on days that cannot be settled yet.
function openNow(days,currentId,labels){
  const sums={}
  for(const day of (days || []).filter(d=>d.status==='recording'))for(const p of day.pending || []){
    if(!(Number(p.amount)>0) || (p.from_participant_id!==currentId && p.to_participant_id!==currentId))continue
    const key=[p.currency,p.from_participant_id,p.to_participant_id].join(':')
    ;(sums[key] ||= {...p,amounts:[]}).amounts.push(p.amount)
  }
  return Object.values(sums).map(p=>({key:[p.currency,p.from_participant_id,p.to_participant_id].join(':'),direction:p.to_participant_id===currentId?`目前${labels[p.from_participant_id] || '同行人'}应付你`:`目前你应付${labels[p.to_participant_id] || '同行人'}`,amountText:money.formatMoney(p.currency,money.sum(p.amounts,p.currency))}))
}
// One day's own balance for the viewer: several transfers one way are summed.
function dayBalance(pending,currentId,describe){
  const parts=[]
  for(const side of ['to_participant_id','from_participant_id']){
    const rows=pending.filter(p=>p[side]===currentId)
    if(rows.length===1)parts.push(`${describe(rows[0])} ${money.formatMoney(rows[0].currency,rows[0].amount)}`)
    else if(rows.length>1){
      const byCurrency={}
      for(const p of rows)(byCurrency[p.currency] ||= []).push(p.amount)
      parts.push((side==='to_participant_id'?'待收 ':'待付 ')+Object.entries(byCurrency).map(([c,amounts])=>money.formatMoney(c,money.sum(amounts,c))).join(' + '))
    }
  }
  return parts.join(' / ')
}
function heroCopy({heroState,trip,cadence,payments,currentId,compatibilityError,days,today=ui.today()}){
  if(heroState==='unavailable')return {heroTitle:'待核对',heroSubtitle:compatibilityError || ''}
  if(heroState==='invalid')return {heroTitle:'需补全',heroSubtitle:'请打开对应日期修正消费'}
  if(heroState==='empty')return {heroTitle:'还没有消费',heroSubtitle:'记下第一笔消费后自动生成日账单'}
  const ongoing=tripOngoing(trip)
  if(cadence==='trip' && ongoing)return {heroTitle:'记录中',heroSubtitle:'旅行结束后一起结清'}
  if(heroState==='recording' || (heroState==='settled' && ongoing)){
    const recordingDays=(days || []).filter(d=>d.status==='recording')
    const earlier=(days || []).filter(d=>d.status!=='recording')
    const earlierSettled=earlier.length>0 && earlier.every(d=>d.status==='settled')
    // 「今天的账」 only when something was spent today.
    const when=settleNote(days,trip,today)
    const next=recordingDays.some(d=>d.date===today)?'今天的账明天可以结清':when?when+'可以结清':''
    if(!earlier.length)return {heroTitle:'记录中',heroSubtitle:next}
    if(recordingDays.length && earlierSettled)return {heroTitle:'之前的都结清了',heroSubtitle:next}
    if(earlierSettled && !recordingDays.length)return {heroTitle:'都结清了',heroSubtitle:next}
    return {heroTitle:'记录中',heroSubtitle:next}
  }
  return {heroTitle:'都结清了',heroSubtitle:finishedSubtitle(payments,currentId)}
}
const {memberLabelMap,tripMemberChoices,NICKNAME_NOT_SAVED}=require('../../services/member-labels')
const paymentStatus=require('../../services/payment-status')
const MAX_MEMBERS=6
Page({
  data:{dayCount:0,hasSummary:false,tripId:'',name:'',currency:'CNY',subtitle:'',days:[],summary:[],pendingDays:0,isOwner:false,memberCount:1,loading:true,error:'',inviteOpen:false,invitePath:'',inviting:false,inviteError:'',dateOpen:false,startDate:'',endDate:'',savedStartDate:'',savedEndDate:'',cadence:'daily',savedCadence:'daily',nickname:'',savedNickname:'',placeholderName:'',memberError:'',canAddMember:false,addingMember:false,manageOpen:false,sheetScrolled:false,heroTitle:'',heroSubtitle:''},
  async onLoad(q){
    this.setData({tripId:q.tripId,name:decodeURIComponent(q.name || ''),currency:q.currency || 'CNY'})
    await this.reload()
    if(q.dateFailed)wx.showToast({title:q.nicknameFailed?'旅行已创建，日期和昵称没有保存，可在管理里修改':'旅行已创建，日期未保存，可在菜单补填',icon:'none'})
    else if(q.nicknameFailed)wx.showToast({title:NICKNAME_NOT_SAVED,icon:'none'})
    if(q.inviteGuide==='1' && !(wx.getStorageSync && wx.getStorageSync('invite-dismissed:'+this.data.tripId)) && this.data.isOwner && this.data.memberCount<2)await this.prepareInvite()
  },
  onShow(){if(this.loaded)return this.reload()},
  async reload(){
    this.setData({loading:true,error:''})
    try{
      const [trips,ledger,members,records]=await Promise.all([api.listTrips().catch(()=>offline.listCachedTrips()),api.getLedger(this.data.tripId),api.listTripMembers(this.data.tripId),api.listExpenses(this.data.tripId)])
      const trip=trips.find(t=>t.id===this.data.tripId)
      if(!trip)throw {message:'旅行不存在或你尚未加入'}
      for(const record of records)record.ledger_summary=(ledger.expense_summaries || []).find(x=>x.id===record.id)
      const nickname=(members.find(m=>m.is_current) || {}).nickname || ''
      this.setData({timezoneOffset:trip.timezone_offset_minutes,timezoneNeedsSetup:trip.timezone_offset_minutes==null,timezoneLabels:timezoneOptions.map(t=>t.label),timezoneLabel:timezoneLabel(trip.timezone_offset_minutes),memberRows:members.map(m=>({...m,label:m.is_current?(String(m.nickname || '').trim()?String(m.nickname).trim()+' · 我':'我'):m.nickname || '同行人',role:m.is_placeholder?'占位成员':m.is_owner?'创建者':'成员',removable:!!m.is_placeholder})),canAddMember:members.length<MAX_MEMBERS && !offline.isLocalTrip(this.data.tripId),cadence:trip.settlement_cadence || 'daily',savedCadence:trip.settlement_cadence || 'daily',nickname,savedNickname:nickname,draftName:trip.name});const labels=memberLabelMap(members)
      const current=(members.find(m=>m.is_current) || {}).id
      const describe=p=>p.to_participant_id===current ? (labels[p.from_participant_id] || '同行人')+'待付你' : '你待付'+(labels[p.to_participant_id] || '同行人')
      // With three or more members some transfers are between others.
      const mine=p=>p.to_participant_id===current || p.from_participant_id===current
      const summary=(ledger.summary || []).filter(p=>!p.offset_only && mine(p)).map(p=>({...p,amountText:money.formatMoney(p.currency,p.amount),direction:describe(p)}))
      offline.cacheLedger(this.data.tripId,ledger)
      const totals=ui.expenseTotals(records,trip.default_currency,labels)
      const days=ledger.days.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(day=>{
        const list=records.filter(r=>r.occurred_at===day.date)
        const open=(day.pending || []).filter(p=>Number(p.amount)>0),pending=open.filter(mine)
        const paid=ledger.payments.filter(p=>!p.revoked_at && p.allocations.some(a=>a.date===day.date))
        const names=paymentStatus.namesFromMembers(members)
        // The tag follows this day's own balance; a transfer across days can point the other way.
        const status=paymentStatus.dayStatus({...day,pending:open},{currentId:current,names,marks:ledger.payer_marks,trip})
        const statusLabel=status.label,statusTone=status.tone
        return {...day,title:ui.dateTitle(day.date),original:ui.originalTotals(list),statusLabel,statusTone,balanceText:pending.length?dayBalance(pending,current,describe):day.status==='settled' && paid.length?'已转 '+paid.map(p=>money.formatMoney(p.currency,ui.dayPayment(p,day.date,ledger.members).amount)).join(' / '):day.status==='settled'?'无需转账':open.length?'其他成员之间待结清':'',hasCarry:Boolean(day.carry_entries && day.carry_entries.length)}
      })
      const card=ui.tripCard(trip,{day_count:days.length})
      const compatibilityError=ledger.compatibilityError || ledger.summary_error || ''
      const heroState=ledger.compatibilityError?'unavailable':ledger.summary_incomplete || ledger.summary_error?'invalid':!records.length?'empty':days.some(d=>d.status==='recording')?'recording':'settled'
      const pendingDates=days.filter(d=>d.status==='pending').map(d=>d.date)
      const nowRows=summary.length || ledger.compatibilityError?[]:openNow(days,current,labels)
      const when=settleNote(days,trip,ui.today())
      const hero=heroCopy({heroState,trip,cadence:trip.settlement_cadence || 'daily',payments:ledger.payments,currentId:current,compatibilityError,days})
      this.setData({name:trip.name,currency:trip.default_currency,isOwner:trip.is_owner,memberCount:members.length,subtitle:[trip.start_date ? trip.start_date.slice(5).replace('-','/')+(trip.end_date?'–'+trip.end_date.slice(5).replace('-','/'):''):'', members.length>1?tripMemberChoices(members).map(m=>m.label).join('、'):'只有你一人'].filter(Boolean).join(' · '),expenseCount:totals.count,originalTotal:totals.original,settlementTotal:totals.settlement,startDate:trip.start_date || '',endDate:trip.end_date || '',savedStartDate:trip.start_date || '',savedEndDate:trip.end_date || '',days,dayCount:days.length,summary,hasSummary:summary.length>0 && !ledger.compatibilityError,compatibilityError,heroState,heroTitle:hero.heroTitle,heroSubtitle:hero.heroSubtitle,mergedNote:mergedDays(pendingDates) || (pendingDates.length?pendingDates[0].slice(5).replace('-','/')+' 的账单':''),nowRows,nowNote:nowRows.length && when?when+'可以结清，之前金额可能会变':'',pendingDays:days.filter(d=>d.status==='pending').length,loading:false,summaryIncomplete:ledger.summary_incomplete,tripOngoing:tripOngoing(trip)})
      this.loaded=true
    }catch(e){this.setData({loading:false,error:e.message || '账单暂时无法加载，请重试',})}
  },
  addExpense(){ui.newExpense({id:this.data.tripId,default_currency:this.data.currency})},
  openDay(e){wx.navigateTo({url:`/pages/day-bill/index?tripId=${encodeURIComponent(this.data.tripId)}&date=${e.currentTarget.dataset.date}&name=${encodeURIComponent(this.data.name)}`})},
  settleTrip(){wx.navigateTo({url:`/pages/day-bill/index?tripId=${encodeURIComponent(this.data.tripId)}&name=${encodeURIComponent(this.data.name)}&dates=${encodeURIComponent(this.data.days.filter(d=>d.status==='pending').map(d=>d.date).join(','))}`})},
  // Stage 6 still owns this screen: the owner can open an invite only while one person is on the trip.
  async prepareInvite(){
    if(!this.data.isOwner || this.data.memberCount>=MAX_MEMBERS || this.data.inviting)return
    if(offline.isLocalTrip(this.data.tripId)){this.setData({inviteOpen:true,inviteError:'旅行已保存在本机，联网同步后即可邀请同行人。'});return}
    this.setData({inviteOpen:true,inviting:true,inviteError:'',invitePath:''})
    try{const invite=await api.createTripInvite(this.data.tripId);this.setData({invitePath:`/pages/trip-invite/index?token=${encodeURIComponent(invite.token)}`})}
    catch(e){this.setData({inviteError:e.message || '邀请创建失败，请重试'})}
    finally{this.setData({inviting:false})}
  },
  closeInvite(){if(wx.setStorageSync)wx.setStorageSync('invite-dismissed:'+this.data.tripId,true);this.setData({inviteOpen:false})},
  onShareAppMessage(){return {title:`邀请你加入「${this.data.name}」一起记账`,path:this.data.invitePath || ui.tripUrl({id:this.data.tripId,name:this.data.name,default_currency:this.data.currency})}},
  menu(){this.setData({manageOpen:true,sheetScrolled:false,draftName:this.data.name,nickname:this.data.savedNickname,cadence:this.data.savedCadence,startDate:this.data.savedStartDate,endDate:this.data.savedEndDate,error:''})},
  onSheetScroll(e){const scrolled=Number(e.detail && e.detail.scrollTop)>0;if(scrolled!==this.data.sheetScrolled)this.setData({sheetScrolled:scrolled})},
  hasUnsavedManage(){
    return this.data.cadence!==this.data.savedCadence
      || String(this.data.nickname || '')!==String(this.data.savedNickname || '')
      || (this.data.isOwner && String(this.data.draftName || '').trim()!==String(this.data.name || ''))
      || (this.data.isOwner && (this.data.startDate!==this.data.savedStartDate || this.data.endDate!==this.data.savedEndDate))
  },
  async closeManage(){
    if(this.data.managing)return
    if(this.hasUnsavedManage()){
      const discard=await ui.confirm('关闭后未保存的名称、日期、结清节奏或昵称会丢失。','有未保存的修改')
      if(!discard)return
      this.setData({cadence:this.data.savedCadence,nickname:this.data.savedNickname,draftName:this.data.name,startDate:this.data.savedStartDate,endDate:this.data.savedEndDate})
    }
    this.setData({manageOpen:false,sheetScrolled:false})
  },
  onDraftName(e){this.setData({draftName:e.detail.value})},
  async setTimezone(e){
    if(!this.data.isOwner||!this.data.timezoneNeedsSetup||this.data.managing)return;
    const selected=timezoneOptions[Number(e.detail.value)];if(!selected)return;
    if(!await ui.confirmOnce(this,'将固定使用 '+selected.label+' 判断每日账单是否结束，双方保持一致，设置后不可更改。','设置旅行时区'))return;
    this.setData({managing:true});try{await api.setTripTimezone(this.data.tripId,selected.offset);await this.reload()}catch(e){this.setData({error:e.message||'时区保存失败'})}finally{this.setData({managing:false})}
  },
  onNickname(e){this.setData({nickname:e.detail.value})},
  // Only the creator switches cadence; it takes effect when settings are saved.
  chooseCadence(e){if(!this.data.isOwner || this.data.managing)return;this.setData({cadence:e.currentTarget.dataset.cadence,error:''})},
  onPlaceholderName(e){this.setData({placeholderName:e.detail.value,memberError:''})},
  // Any member adds someone who does not use the app, by name.
  async addPlaceholder(){
    if(this.data.addingMember || !this.data.canAddMember)return
    const name=String(this.data.placeholderName || '').trim()
    if(!name)return this.setData({memberError:'请填写成员的名字'})
    this.setData({addingMember:true,memberError:''})
    try{await api.addPlaceholder(this.data.tripId,name);this.setData({placeholderName:''});if(wx.showToast)wx.showToast({title:'已添加 '+name,icon:'none'});await this.reload()}
    catch(e){this.setData({memberError:e.message || '添加失败，请重试'})}
    finally{this.setData({addingMember:false})}
  },
  async removePlaceholder(e){
    const member=(this.data.memberRows || []).find(m=>m.id===e.currentTarget.dataset.id)
    if(!member || !member.removable || this.data.addingMember)return
    if(!await ui.confirmOnce(this,`删除后 ${member.label} 不再出现在这段旅行里。已有消费或结清记录的成员不能删除。`,'删除占位成员'))return
    this.setData({addingMember:true,memberError:''})
    try{await api.deletePlaceholder(this.data.tripId,member.id);await this.reload()}
    catch(e){this.setData({memberError:e.message || '删除失败，请重试'})}
    finally{this.setData({addingMember:false})}
  },
  async saveManage(){
    if(this.data.managing)return
    if(this.data.isOwner && this.data.cadence==='trip' && !this.data.endDate)return this.setData({error:'整趟结需要先设置旅行结束日期'})
    this.setData({managing:true,error:''})
    try{
      if(this.data.nickname.trim())await api.updateTripNickname(this.data.tripId,this.data.nickname.trim())
      if(this.data.isOwner){
        if(this.data.draftName.trim()!==this.data.name)await api.updateTripName(this.data.tripId,this.data.draftName.trim())
        // Whole-trip settlement needs an end date: save the date first when
        // switching to it, and switch back to daily before a date is cleared.
        const cadence=this.data.cadence,changed=cadence!==this.data.savedCadence
        const dates=()=>api.updateTripDates(this.data.tripId,{start_date:this.data.startDate || null,end_date:this.data.endDate || null})
        if(changed && cadence==='daily'){await api.setSettlementCadence(this.data.tripId,cadence);this.setData({savedCadence:cadence})}
        await dates()
        if(changed && cadence==='trip'){await api.setSettlementCadence(this.data.tripId,cadence);this.setData({savedCadence:cadence})}
      }
      this.setData({manageOpen:false});if(wx.showToast)wx.showToast({title:'已保存设置',icon:'success'});await this.reload()
    }catch(e){this.setData({error:e.message || '设置保存失败'})}finally{this.setData({managing:false})}
  },
  async deleteManagedTrip(){
    if(!this.data.isOwner || this.data.managing)return
    if(!await ui.confirmOnce(this,'将永久删除旅行、全部消费、邀请和结算记录。','删除旅行'))return
    try{await api.deleteTrip(this.data.tripId);wx.reLaunch({url:'/pages/trips/index'})}
    catch(e){this.setData({error:e.message || '删除失败'})}
  },
  onDates(e){this.setData({startDate:e.detail.start,endDate:e.detail.end})},
  async saveDates(){try{await api.updateTripDates(this.data.tripId,{start_date:this.data.startDate || null,end_date:this.data.endDate || null});this.setData({dateOpen:false});await this.reload()}catch(e){this.setData({error:e.message || '日期保存失败'})}},
  closeDates(){this.setData({dateOpen:false})},stop(){},
})
