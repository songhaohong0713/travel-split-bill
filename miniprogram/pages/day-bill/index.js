const api=require('../../services/api')
const ui=require('../../services/ledger-view')
const {memberLabelMap}=require('../../services/member-labels')
const money=require('../../services/money')
const offline=require('../../services/offline-trips')
const multiBill=require('../../services/multi-bill')
const settle=require('../../services/settle-actions')
const paymentStatus=require('../../services/payment-status')
const form=require('../../services/expense-form')
// A day that cannot be settled yet: when it can, and what it would be right now.
function waitCard(date,{trip,pending,who,currentId,today}){
 const when=paymentStatus.settleDay(date,{today,trip})
 const title=when.afterTrip?'旅行结束后一起结清':paymentStatus.settleDayText(when)+'可以结清'
 const lead=when.afterTrip?'旅行结束前还可能继续记账，金额会变。':date>today?'这一天还没到，金额可能会变。':'今天还可能继续记账，金额会变。'
 const me=String(currentId||''),mine=(pending||[]).filter(p=>Number(p.amount)>0&&(String(p.from_participant_id)===me||String(p.to_participant_id)===me))
 const now=mine.map(p=>(String(p.from_participant_id)===me?'你要付'+who(p.to_participant_id).name:who(p.from_participant_id).name+'要付你')+' '+money.formatMoney(p.currency,p.amount))
 return {title,text:lead+(now.length?'目前'+now.join('，')+'。':'')}
}
// Which rows can be swiped away, and the hint that says so.
function withDelete(rows,records,viewer){
 const out=rows.map(row=>({...row,canDelete:form.canDelete(records.find(r=>r.id===row.id),viewer)})),count=out.filter(r=>r.canDelete).length
 return {rows:out,hint:!count?'':count===out.length?'左滑可删除':'自己记的可左滑删除'}
}
const orderedDates=dates=>Array.from(new Set(dates)).sort()
function decodeQuery(value){try{return decodeURIComponent(String(value || ''))}catch(_){return String(value || '')}}
function timeLabel(value){if(!value)return '';const d=new Date(value);const day=`${d.getMonth()+1}/${d.getDate()}`;const today=new Date();return `${d.toDateString()===today.toDateString()?'今天':day} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`}
Page({
 data:{multi:false,multiRows:[],myRows:[],otherRows:[],cards:[],cardCount:0,waitCard:null,expenseRows:[],deleteHint:'',swipedId:'',splits:[],multiExpenses:[],expenseCount:0,transferCount:0,hasGroups:false,tripId:'',date:'',all:false,name:'',loading:true,busy:false,actingIndex:-1,actingKind:'',confirming:false,allSettled:false,loadedView:false,transferTitle:'转账',error:'',day:null,expenses:[],payments:[],pending:[],groupRows:[],previewGroups:[],scopeDates:[],scopeMessage:'',transfers:[],carry:[],carriedTo:[]},
 onLoad(q){this.selectedDates=q.date?[q.date]:q.dates?orderedDates(decodeQuery(q.dates).split(',').filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d))):null;if(this.selectedDates&&!this.selectedDates.length)this.selectedDates=null;this.queryDates=q.date?null:this.selectedDates;if(wx.setNavigationBarTitle)wx.setNavigationBarTitle({title:q.date?'当天账单':'合并结清'});this.setData({tripId:q.tripId,date:q.date || '',all:!q.date,name:decodeQuery(q.name),title:q.date?ui.dateTitle(q.date):'合并结清',loadedView:true});return this.reload()},
 onShow(){if(this.loaded)return this.reload()},
 // The trip as last listed: its name, and whether it is settled as a whole.
 async resolveTripName(){
  const cached=offline.listCachedTrips().find(t=>t.id===this.data.tripId)
  this.trip=cached || null
  if(this.data.name && this.data.name!=='旅行账本')return this.data.name
  if(cached?.name)return cached.name
  if(typeof api.listTrips!=='function')return ''
  try{this.trip=(await api.listTrips()).find(t=>t.id===this.data.tripId)||null;return (this.trip||{}).name || ''}catch(_){return ''}
 },
 async reload(){
  const requestId=(this.loadSequence||0)+1;this.loadSequence=requestId
  this.setData({loading:true,canSettle:false,payerWaiting:false,error:'',previewGroups:[],scopeDates:[],transfers:[],pending:[],scopeMessage:''})
  try{
   const [ledger,records,members,tripName]=await Promise.all([api.getLedger(this.data.tripId),api.listExpenses(this.data.tripId),api.listTripMembers(this.data.tripId),this.resolveTripName()])
   if(requestId!==this.loadSequence)return
   for(const record of records)record.ledger_summary=(ledger.expense_summaries || []).find(x=>x.id===record.id)
   this.ledgerPayments=ledger.payments || []
   this.ledger=ledger
   if(members.length>2)return await this.showMulti(ledger,records,members,tripName,requestId)
   const labels=memberLabelMap(members)
   const current=(members.find(m=>m.is_current) || {}).id
   const who=multiBill.people(members,current),person=id=>who[String(id)]||multiBill.unknown(id)
   const viewer={isCreator:!!((members.find(m=>m.is_current)||{}).is_owner||(this.trip&&this.trip.is_owner)),memberId:current}
   const ordered=members.slice().sort((a,b)=>Number(!!b.is_current)-Number(!!a.is_current))
   const day=ledger.days.find(d=>d.date===this.data.date) || null
   const closed=ledger.days.filter(d=>d.status!=='recording')
   if(this.data.all&&!this.selectedDates){const pendingDates=closed.filter(d=>d.status==='pending').map(d=>d.date);this.selectedDates=orderedDates(pendingDates.length?pendingDates:closed.map(d=>d.date))}
   let scope=this.data.all?this.selectedDates:[this.data.date]
   const filtered=records.filter(r=>this.data.all?scope.includes(r.occurred_at):r.occurred_at===this.data.date)
   const expenses=filtered.map(r=>({...money.expenseView(r,ledger.currency,labels),date:r.occurred_at}))
   const nicknames=Object.fromEntries(members.map(m=>[String(m.id),String(m.nickname || '').trim() || '同行人']))
   this.nicknames=nicknames
   const pending=(day && day.pending || []).map(p=>({...p,text:`${labels[p.from_participant_id] || '同行人'} 应付 ${labels[p.to_participant_id] || '同行人'}`}))
   const carriedTo=ledger.days.flatMap(d=>(d.carry_entries||[]).filter(c=>scope.includes(c.source_date)).map(c=>({...c,date:d.date,title:ui.dateTitle(d.date),amountText:money.formatMoney(c.currency,c.amount)})));this.setData({carriedTo,timezoneNeedsSetup:ledger.timezone_offset_minutes===null});
   const groups=day && day.groups || []
   const groupRows=groups.map(g=>({currency:g.currency,members:ordered.map(m=>({id:m.id,name:labels[m.id],paid:money.formatMoney(g.currency,(g.paid_by_participant[m.id] || {}).amount || '0'),responsibility:money.formatMoney(g.currency,(g.responsibility_by_participant[m.id] || {}).amount || '0')}))}))
   const payments=ledger.payments.filter(p=>(p.allocations || []).some(a=>scope.includes(a.date))).map(p=>({...p,by:labels[p.created_by] || '同行人',time:timeLabel(p.created_at),direction:`${labels[p.from_participant_id] || '同行人'} → ${labels[p.to_participant_id] || '同行人'}`})).reverse()
   const active=payments.filter(p=>!p.revoked_at)
   const transferView=p=>{
    const mark=(ledger.payer_marks || []).find(m=>!m.revoked_at && !m.confirmed_payment_id && !m.stale && m.currency===p.currency && m.from_participant_id===p.from_participant_id && m.to_participant_id===p.to_participant_id && money.units(m.amount,p.currency)===money.units(p.amount,p.currency) && (m.dates || []).length===scope.length && scope.every(d=>(m.dates || []).includes(d)))
    const recipient=!!p.offset_only || p.to_participant_id===current
    const names=paymentStatus.namesFromMembers(members)
    const status=paymentStatus.transferStatus({...p,marked:!!mark,mark,status:p.settled?'settled':mark?'marked':'pending'},{currentId:current,names})
    // The same card as trips of three or more members show.
    const card=multiBill.transferRow({status:p.settled?'settled':mark?'marked':'pending',payment_id:p.settled?p.id:undefined,mark_id:mark&&mark.id,currency:p.currency,amount:p.amount,from_participant_id:p.from_participant_id,to_participant_id:p.to_participant_id,offset_only:p.offset_only,dates:scope},{who:person,current,payments:ledger.payments,marks:ledger.payer_marks})
    return {...p,card,viewKey:p.id || p.currency,amountText:money.formatMoney(p.currency,p.amount),recipient,marked:!!mark,markId:mark && mark.id,markText:status.markedNote,statusLabel:status.label,revokeMark:status.canRevokeMark,from:labels[p.from_participant_id] || '同行人',to:labels[p.to_participant_id] || '同行人',fromNickname:nicknames[String(p.from_participant_id)] || '同行人',toNickname:nicknames[String(p.to_participant_id)] || '同行人',fromIsCurrent:p.from_participant_id===current,toIsCurrent:p.to_participant_id===current,fromAvatar:Array.from(labels[p.from_participant_id] || '同行人')[0],toAvatar:Array.from(labels[p.to_participant_id] || '同行人')[0],fromColor:(who[String(p.from_participant_id)]||{}).color||'#8F8C84',toColor:(who[String(p.to_participant_id)]||{}).color||'#8F8C84'}
   }
   const transfers=(day && day.status==='settled'?active.map(p=>({...ui.dayPayment(p,this.data.date,ledger.members || members.map(m=>m.id)),settled:true})):pending).map(transferView)
   const dayTag=day?paymentStatus.dayStatus({...day,pending:transfers,transfers},{currentId:current,names:paymentStatus.namesFromMembers(members),marks:ledger.payer_marks,trip:this.trip}):{label:'',tone:''}
   const recording=!!(day&&day.status==='recording'),listed=withDelete(multiBill.expenseRows(filtered,ledger,person,labels),filtered,viewer)
   const order=Object.keys(who).sort((a,b)=>Number(who[b].current)-Number(who[a].current))
   this.setData({multi:false,cards:recording?[]:transfers.map((t,index)=>({...t.card,index})),cardCount:recording?0:transfers.length,waitCard:recording?waitCard(this.data.date,{trip:this.trip,pending:day.pending,who:person,currentId:current,today:ui.today()}):null,expenseRows:listed.rows,deleteHint:listed.hint,swipedId:'',splits:day&&(day.groups||[]).every(g=>g.net_by_participant)?multiBill.splitRows(day,person,order):[]})
   const compatibilityError=ledger.compatibilityError || '';const actionable=transfers.filter(t=>!t.settled && (t.recipient || !t.marked));const action=actionable[0];this.setData({name:tripName || this.data.name || '旅行账本',memberCount:members.length,compatibilityError,hasTransfers:transfers.length>0,transferTitle:transfers.length?(transfers[0].recipient?'收款':'付款'):'转账',allSettled:false,current,day,labels,expenses,expenseCount:expenses.length,payments,hasActivePayments:active.length>0,groupRows,hasGroups:groupRows.length>0,pending,transfers,transferCount:transfers.length,hasCarry:!!(day && day.carry_entries && day.carry_entries.length),carry:day && day.carry_entries || [],title:this.data.all?'合并结清':this.data.date?ui.dateTitle(this.data.date):'当天账单',original:ui.originalTotals(filtered),statusLabel:dayTag.label,statusTone:dayTag.tone,billCurrency:groupRows.length===1?groupRows[0].currency:'',canSettle:!compatibilityError && !!(day && day.status==='pending' && actionable.length),paymentLabel:actionable.length>1?'处理 '+actionable.length+' 笔待结清':action?(action.recipient?'确认已收款 ':'我已付款 ')+action.amountText:transfers.length?'已标记付款，等待确认':'',payerWaiting:transfers.length>0 && actionable.length===0 && day?.status!=='settled',payerWaitNote:(transfers.find(t=>t.revokeMark) || {}).markText || '',payerWaitMarkId:(transfers.find(t=>t.revokeMark) || {}).markId || '',loading:this.data.all,historyPending:ledger.history_status==='pending'})
   this.loaded=true
   if(this.data.all){
    if(!closed.length){this.setData({scopeMessage:'还没有待结清日期',loading:false});return}
    const p=await api.previewPayment(this.data.tripId,scope)
    if(requestId!==this.loadSequence)return
    if(p.groups.length && p.dates && p.dates.length){scope=orderedDates(p.dates);this.selectedDates=scope;const visible=records.filter(r=>scope.includes(r.occurred_at));const shown=withDelete(multiBill.expenseRows(visible,ledger,person,labels),visible,viewer);this.setData({expenses:visible.map(r=>({...money.expenseView(r,ledger.currency,labels),date:r.occurred_at})),expenseRows:shown.rows,deleteHint:shown.hint,expenseCount:visible.length,original:ui.originalTotals(visible)})}
    const history=active.filter(payment=>(payment.allocations||[]).some(a=>scope.includes(a.date)&&money.units(a.amount,payment.currency)!==BigInt(0))).map(payment=>({...ui.scopePayment(payment,scope,ledger.members || members.map(m=>m.id)),settled:true})).map(transferView)
    const allTransfers=[...p.groups.map(transferView),...history.filter(t=>!p.groups.some(g=>g.currency===t.currency))],allActions=allTransfers.filter(t=>!t.settled && (t.recipient || !t.marked));this.setData({cards:allTransfers.map((t,index)=>({...t.card,index})),cardCount:allTransfers.length,loading:false,allSettled:p.groups.length===0,transferTitle:allTransfers.length?(allTransfers[0].recipient?'收款':'付款'):'转账',hasTransfers:allTransfers.length>0,payerWaiting:p.groups.length>0 && !allActions.length,previewGroups:p.groups,scopeDates:scope,transferCount:allTransfers.length,transfers:allTransfers,canSettle:!compatibilityError && allActions.length>0,paymentLabel:allActions.length>1?'处理 '+allActions.length+' 笔待结清':allActions.length?(allActions[0].offset_only?'确认抵扣结清 ':allActions[0].recipient?'确认已收款 ':'我已付款 ')+allActions[0].amountText:allTransfers.length?'已标记付款，等待确认':'',scopeMessage:'包含：'+scope.map(d=>ui.dateTitle(d)).join('、'),statusLabel:p.groups.length===0?paymentStatus.LABELS.settled:paymentStatus.aggregateStatus(allTransfers,{currentId:current,names:paymentStatus.namesFromMembers(members)}).label,statusTone:p.groups.length===0?'settled':paymentStatus.aggregateStatus(allTransfers,{currentId:current,names:paymentStatus.namesFromMembers(members)}).tone,payerWaitNote:(allTransfers.find(t=>t.revokeMark) || {}).markText || '',payerWaitMarkId:(allTransfers.find(t=>t.revokeMark) || {}).markId || ''})
   }
  }catch(e){if(requestId!==this.loadSequence)return;this.setData({loading:false,error:e.message || '账单暂时无法加载，请重试',transfers:[],previewGroups:[],scopeDates:[]})}
 },
 async showMulti(ledger,records,members,tripName,requestId){
  const currentId=(members.find(m=>m.is_current) || {}).id
  const scope=this.data.all?null:[this.data.date]
  let p=null
  if(this.data.all){
   // Combined settlement: the open proposal of every closed day. A failed
   // preview is an error, never "nothing left to settle".
   p=await api.previewPayment(this.data.tripId,null)
   if(requestId!==this.loadSequence)return
   // Only the days this settlement covers are counted and listed. Once all
   // are settled the proposal names none: keep the days the page was opened for.
   const asked=this.queryDates || []
   this.selectedDates=p.dates && p.dates.length?orderedDates(p.dates):asked.length?asked:orderedDates((ledger.days || []).filter(d=>d.status!=='recording').map(d=>d.date))
  }
  const covered=this.selectedDates || []
  const filtered=records.filter(r=>this.data.all?covered.includes(r.occurred_at):r.occurred_at===this.data.date)
  const view=multiBill.dayView({ledger,members,currentId,date:this.data.date,records:filtered,trip:this.trip})
  let rows=view.rows
  if(this.data.all){
   const known=multiBill.people(members,currentId)
   const marks=(ledger.payer_marks || []).filter(m=>!m.revoked_at && !m.confirmed_payment_id && !m.stale)
   rows=(p.transfers || []).map(t=>{const mark=marks.find(m=>multiBill.sameTransfer(m,t) && money.units(m.amount,t.currency)===money.units(t.amount,t.currency))
return multiBill.transferRow({...t,status:mark?'marked':'pending',mark_id:mark && mark.id,dates:mark?mark.dates:p.dates},{who:id=>known[String(id)] || {id,name:'已退出的成员',speak:'已退出的成员',initial:'?',color:'#8F8C84'},current:currentId,payments:ledger.payments,marks:ledger.payer_marks})})
  }
  rows=rows.map((row,index)=>({...row,index}))
  this.multiRows=rows
  this.currentId=currentId
  this.loaded=true
  const names=paymentStatus.namesFromMembers(members)
  const multiStatus=this.data.all?paymentStatus.aggregateStatus(rows.map(r=>r.raw || r),{currentId,names}):{label:view.statusLabel,tone:view.status}
  const person=id=>multiBill.people(members,currentId)[String(id)]||multiBill.unknown(id)
  const recording=!this.data.all&&view.status==='recording'
  const listed=withDelete(view.expenses,filtered,{isCreator:!!((members.find(m=>m.is_current)||{}).is_owner||(this.trip&&this.trip.is_owner)),memberId:currentId})
  // The viewer's transfers are cards; those between others are one line each.
  const shown=recording?[]:rows
  this.setData({multi:true,loading:false,name:tripName || this.data.name || '旅行账本',memberCount:members.length,expenseCount:filtered.length,original:ui.originalTotals(filtered),statusLabel:this.data.all?(rows.length?multiStatus.label || paymentStatus.LABELS.other:paymentStatus.LABELS.settled):view.statusLabel,statusTone:this.data.all?(rows.length?multiStatus.tone || 'waiting':'settled'):view.statusTone,day:view.day,multiStatus:this.data.all?'pending':view.status,transferSummary:this.data.all?`共 ${rows.length} 笔`:view.transferSummary,multiRows:rows,myRows:shown.filter(r=>r.role!=='other'),otherRows:shown.filter(r=>r.role==='other'),cardCount:shown.length,waitCard:recording?waitCard(this.data.date,{trip:this.trip,pending:view.day&&view.day.pending,who:person,currentId,today:ui.today()}):null,multiCount:rows.length,splits:this.data.all?[]:view.splits,multiExpenses:view.expenses,expenseRows:listed.rows,deleteHint:listed.hint,swipedId:'',carriedOut:view.carriedOut,unmatched:view.unmatched,footnote:view.footnote,timezoneNeedsSetup:ledger.timezone_offset_minutes===null,scope,currentId})
 },
 // What a card reports. Trips of two keep their own way of settling.
 cardAction(e){
  const kind=e.detail.kind,index=Number(e.currentTarget.dataset.index)
  if(this.data.multi)return this.act({currentTarget:{dataset:{index,kind}}})
  if(kind==='copy')return this.copyAmount({currentTarget:{dataset:{index}}})
  return this.confirmPayment()
 },
 cardRevoke(e){return this.revoke({currentTarget:{dataset:{id:e.detail.paymentId}}})},
 cardRevokeMark(e){return this.revokeMark({currentTarget:{dataset:{index:e.currentTarget.dataset.index,id:e.detail.markId}}})},
 openTransfer(e){
  const index=Number(e.currentTarget.dataset.index),view=this.data.multi?this.data.multiRows[index]:this.data.cards[index]
  if(!view||!view.from)return
  const dates=view.dates&&view.dates.length?view.dates:this.data.date?[this.data.date]:(this.selectedDates||[])
  wx.navigateTo({url:'/pages/transfer/index?tripId='+encodeURIComponent(this.data.tripId)+'&name='+encodeURIComponent(this.data.name)+'&dates='+encodeURIComponent(dates.join(','))+'&from='+encodeURIComponent(view.from.id)+'&to='+encodeURIComponent(view.to.id)+'&currency='+view.currency})
 },
 // A swipe to the left opens the row's delete button; only one row at a time.
 rowTouchStart(e){const t=e.touches&&e.touches[0];this.touch=t?{id:e.currentTarget.dataset.id,x:t.clientX,y:t.clientY}:null},
 rowTouchMove(e){
  const start=this.touch,t=e.touches&&e.touches[0];if(!start||start.done||!t)return
  const dx=t.clientX-start.x,dy=t.clientY-start.y
  if(Math.abs(dx)<=Math.abs(dy)||Math.abs(dx)<24)return
  start.done=true
  const row=this.data.expenseRows.find(r=>r.id===start.id)
  if(dx<0&&row&&row.canDelete)this.setData({swipedId:start.id})
  else if(dx>0&&this.data.swipedId===start.id)this.setData({swipedId:''})
 },
 rowTouchEnd(){this.touch=null},
 async deleteRow(e){
  const id=e.currentTarget.dataset.id,row=this.data.expenseRows.find(r=>r.id===id)
  if(!row||!row.canDelete||this.data.busy)return
  const confirmed=await new Promise(resolve=>wx.showModal({title:'删除这笔消费？',content:'删除后当天账单会重新计算。',success:r=>resolve(r.confirm),fail:()=>resolve(false)}))
  if(!confirmed)return
  this.setData({busy:true,error:''})
  try{await api.deleteExpense(this.data.tripId,id);await this.reload()}
  catch(err){this.setData({error:err.message||'删除失败'})}
  finally{this.setData({busy:false,swipedId:''})}
 },
 openCarriedOut(){if(this.data.carriedOut)wx.navigateTo({url:'/pages/day-bill/index?tripId='+encodeURIComponent(this.data.tripId)+'&date='+this.data.carriedOut.date+'&name='+encodeURIComponent(this.data.name)})},
 async act(e){
  if(this.data.busy)return
  const index=Number(e.currentTarget.dataset.index)
  const view=this.data.multiRows[index]
  const kind=e.currentTarget.dataset.kind
  if(!view)return
  if(kind==='copy')return wx.setClipboardData({data:view.amount})
  this.setData({busy:true,actingIndex:index,actingKind:kind,error:''})
  let actionError=''
  try{
   let confirmed
   try{confirmed=await settle.ask(view,kind)}
   catch(err){actionError=(err&&err.message)||'确认框无法打开，请重试';return}
   if(!confirmed)return
   const actionId=view.viewKey || index
   this.pendingActions=this.pendingActions||{}
   try{
    await settle.perform({api,tripId:this.data.tripId,view,kind,dates:this.data.all?(this.selectedDates && this.selectedDates.length?this.selectedDates:null):null,attempt:this.pendingActions[actionId]})
    delete this.pendingActions[actionId]
   }catch(err){
    if(err && err.code==='NETWORK_ERROR' && err.attempt) this.pendingActions[actionId]=err.attempt
    else delete this.pendingActions[actionId]
    throw err
   }
   await this.reload()
  }catch(err){
   actionError=(err&&err.message)||'操作失败，请刷新后重试'
   await this.reload()
  }finally{
   this.setData({busy:false,actingIndex:-1,actingKind:''})
   if(actionError)this.setData({error:actionError})
  }
 },
 async revokeMark(e){
  const view=this.data.multi?this.data.multiRows[Number(e.currentTarget.dataset.index)]:{markId:e.currentTarget.dataset.id || this.data.payerWaitMarkId}
  if(!view || !view.markId || this.data.busy)return
  if(!await ui.confirmOnce(this,'撤销后对方会看到这笔回到待付款。','撤销付款标记？'))return
  this.setData({busy:true,error:''})
  try{await api.revokePayerMark(this.data.tripId,view.markId)
await this.reload()}
  catch(err){await this.reload()
this.setData({error:err.message || '撤销失败'})}finally{this.setData({busy:false})}
 },
 async confirmPayment(){
  if(this.data.loading || this.data.compatibilityError || this.data.confirming || this.data.busy || this.data.payerWaiting || (this.data.day && this.data.day.status==='recording'))return
  this.setData({confirming:true,error:''})
  try{
   const dates=this.data.all?(this.selectedDates || (this.data.scopeDates.length?this.data.scopeDates:null)):[this.data.date]
   let p=await api.previewPayment(this.data.tripId,dates)
   if(!p.groups.length){wx.showToast({title:'当前无需转账',icon:'none'});return}
   let wrote=false
   for(const currency of p.groups.map(g=>g.currency)){
    p=await api.previewPayment(this.data.tripId,dates)
    const g=p.groups.find(g=>g.currency===currency);if(!g)continue
    let marks=this.data.transfers
    if(typeof api.getLedger==='function'){const ledger=await api.getLedger(this.data.tripId);marks=(ledger.payer_marks || []).filter(m=>!m.revoked_at && !m.confirmed_payment_id && !m.stale && m.currency===currency && money.units(m.amount,currency)===money.units(g.amount,currency) && (m.dates || []).length===p.dates.length && p.dates.every(d=>(m.dates || []).includes(d))).map(m=>({...m,marked:true,markId:m.id}))}
    const validMark=marks.find(t=>t.currency===currency && t.marked)
    if(!g.offset_only && g.to_participant_id!==this.data.current && validMark)continue
    const content=g.offset_only?'所选日期互相抵扣，无需实际转账。确认结清？':`${this.data.labels[g.from_participant_id] || '同行人'} 应付 ${this.data.labels[g.to_participant_id] || '同行人'} ${g.amount} ${g.currency}。请核对已实际转账后再标记。`
    const recipient=!!g.offset_only || g.to_participant_id===this.data.current
    this.setData({busy:false})
    if(!await ui.confirm(content,recipient?'确认已收款':'我已付款')){if(wrote)await this.reload();return}
    this.setData({busy:true})
    const mark=validMark
    const payload={dates:p.dates,token:p.token,currency}
    this.settleAttempts=this.settleAttempts||{}
    const pending=this.settleAttempts[currency]
    const settleKey=pending && pending.key || settle.newKey()
    const body=pending && pending.payload || payload
    try{
     if(recipient){if(!pending && mark && mark.markId)body.mark_id=mark.markId;await api.markPayment(this.data.tripId,body,settleKey)}
     else await api.markPaid(this.data.tripId,body,settleKey)
     delete this.settleAttempts[currency]
    }catch(err){
     if(err && err.code==='NETWORK_ERROR') this.settleAttempts[currency]={key:settleKey,payload:body}
     else delete this.settleAttempts[currency]
     throw err
    }
    wrote=true
   }
   await this.reload()
  }catch(e){await this.reload();this.setData({error:e.message || '结清失败，请刷新后重试'})}
  finally{this.setData({busy:false,confirming:false})}
 },
 async revoke(e){
  if(this.data.loading || this.data.busy || this.data.confirming)return
  const id=e && e.currentTarget.dataset.id
  const pool=this.data.multi?(this.ledgerPayments || []):this.data.payments
  const records=id?pool.filter(p=>p.id===id):pool.filter(p=>!p.revoked_at)
  if(!records.length)return
  const affected=orderedDates(records.flatMap(p=>(p.allocations||[]).map(a=>a.date)));if(!await ui.confirmOnce(this,'将撤销以下日期的结清：'+affected.map(d=>ui.dateTitle(d)).join('、')+'。历史转账记录仍会保留；如有后续结清依赖，需先撤销后续记录。','撤销结清？'))return
  this.setData({busy:true,error:''})
  try{for(const p of records){this.revokeKeys=this.revokeKeys||{};this.revokeKeys[p.id]=this.revokeKeys[p.id]||'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16)});await api.revokePayment(this.data.tripId,p.id,this.revokeKeys[p.id])}await this.reload()}
  catch(err){await this.reload();this.setData({error:err.message || '撤销失败'})}finally{this.setData({busy:false})}
 },
 copyAmount(e){const p=this.data.transfers[Number(e.currentTarget.dataset.index || 0)];if(p)wx.setClipboardData({data:p.amount})},
 onShareAppMessage(){return {title:this.data.name+' · '+this.data.title+'账单，请核对',path:'/pages/day-bill/index?tripId='+encodeURIComponent(this.data.tripId)+(this.data.date?'&date='+this.data.date:this.selectedDates?'&dates='+encodeURIComponent(this.selectedDates.join(',')):'')+'&name='+encodeURIComponent(this.data.name)}},
 openCarry(e){wx.navigateTo({url:'/pages/day-bill/index?tripId='+encodeURIComponent(this.data.tripId)+'&date='+e.currentTarget.dataset.date+'&name='+encodeURIComponent(this.data.name)})},
 openExpense(e){if(this.data.swipedId){this.setData({swipedId:''});return}wx.navigateTo({url:`/pages/expense/index?tripId=${encodeURIComponent(this.data.tripId)}&expenseId=${encodeURIComponent(e.currentTarget.dataset.id)}`})},
})
