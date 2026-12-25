const api=require('../../services/api')
const ui=require('../../services/ledger-view')
const money=require('../../services/money')
const offline=require('../../services/offline-trips')
const multiBill=require('../../services/multi-bill')
const detail=require('../../services/transfer-detail')
const settle=require('../../services/settle-actions')
const CHANGED='账单有变化，请返回刷新'
function unitName(currency){return currency==='CNY'?'人民币':currency}
Page({
 data:{tripId:'',name:'',loading:true,error:'',gone:false,card:null,merged:'',lines:[],totalLabel:'',totalText:'',totalTone:'',sentence:'',rateNote:'',copyLabel:'',actions:[],busy:false,actingKind:''},
 async onLoad(q){
  this.query={dates:decodeURIComponent(q.dates || '').split(',').filter(Boolean),from:decodeURIComponent(q.from || ''),to:decodeURIComponent(q.to || ''),currency:q.currency || 'CNY'}
  this.setData({tripId:q.tripId,name:decodeURIComponent(q.name || '')})
  await this.reload()
 },
 async reload(){
  this.setData({loading:true,error:'',gone:false})
  try{
   const tripId=this.data.tripId
   const [ledger,records,members,trips]=await Promise.all([api.getLedger(tripId),api.listExpenses(tripId),api.listTripMembers(tripId),api.listTrips().catch(()=>offline.listCachedTrips())])
   const trip=(trips || []).find(t=>t.id===tripId) || {}
   const currentId=(members.find(m=>m.is_current) || {}).id
   const known=multiBill.people(members,currentId),who=id=>known[String(id)] || multiBill.unknown(id)
   this.ledger=ledger;this.members=members;this.currentId=currentId;this.duo=members.length<=2
   const row=this.duo?await this.duoRow(ledger,members):await this.multiRow(ledger)
   if(!row){this.setData({loading:false,gone:true,card:null,actions:[],name:trip.name || this.data.name});return}
   const card=multiBill.transferRow(row,{who,current:currentId,payments:ledger.payments,marks:ledger.payer_marks})
   const view=detail.explain({ledger,row,who,currentId})
   const dates=detail.sortedDates(row.dates)
   const inScope=records.filter(r=>dates.includes(r.occurred_at))
   const foreign=inScope.some(r=>{const e=money.expenseView(r,ledger.currency,{});return e.settlementText && e.settlementText!==e.originalText})
   this.card=card;this.records=inScope
   const other=card.role==='pay'?card.to:card.role==='receive'?card.from:null
   this.setData({loading:false,name:trip.name || this.data.name,card,merged:detail.mergedNote(dates),lines:view.lines,totalLabel:view.totalLabel,totalText:view.totalText,totalTone:view.totalTone,sentence:view.sentence,rateNote:foreign?`每笔消费按当天的参考汇率折算成${unitName(ledger.currency || row.currency)}。`:'',copyLabel:other && row.status!=='settled'?`复制账单，发给${other.name}核对`:'',actions:card.role==='other'?[]:card.actions})
  }catch(e){this.setData({loading:false,error:(e && e.message) || '账单暂时无法加载，请重试'})}
 },
 // Three or more members: the ledger lists every transfer; an open one must
 // still be in the current proposal.
 async multiRow(ledger){
  const row=detail.find(ledger,this.query)
  if(!row || row.status==='settled')return row
  const mark=row.status==='marked'?(ledger.payer_marks || []).find(m=>m.id===row.mark_id):null
  const p=await api.previewPayment(this.data.tripId,mark?(mark.dates || row.dates):null)
  const fresh=(p.transfers || p.groups || []).find(t=>multiBill.sameTransfer(t,row) && money.units(t.amount,row.currency)===money.units(row.amount,row.currency))
  return fresh?row:null
 },
 // Two members: the day bill shows the proposal for exactly these days.
 async duoRow(ledger,members){
  const q=this.query,ids=ledger.members || members.map(m=>m.id)
  const p=await api.previewPayment(this.data.tripId,q.dates.length?q.dates:null)
  const scope=(p.dates && p.dates.length?p.dates:q.dates)
  const g=(p.groups || []).find(g=>g.currency===q.currency && !g.offset_only && String(g.from_participant_id)===q.from && String(g.to_participant_id)===q.to)
  if(g){
   const mark=(ledger.payer_marks || []).find(m=>!m.revoked_at && !m.confirmed_payment_id && !m.stale && m.currency===g.currency && m.from_participant_id===g.from_participant_id && m.to_participant_id===g.to_participant_id && money.units(m.amount,g.currency)===money.units(g.amount,g.currency) && detail.sameDates(m.dates,scope))
   return {status:mark?'marked':'pending',mark_id:mark && mark.id,currency:g.currency,amount:g.amount,from_participant_id:g.from_participant_id,to_participant_id:g.to_participant_id,dates:scope}
  }
  const paid=(ledger.payments || []).filter(x=>!x.revoked_at && x.currency===q.currency && (x.allocations || []).some(a=>q.dates.includes(a.date))).map(x=>({raw:x,view:ui.scopePayment(x,q.dates,ids)})).find(x=>String(x.view.from_participant_id)===q.from && String(x.view.to_participant_id)===q.to)
  return paid?{status:'settled',payment_id:paid.raw.id,currency:q.currency,amount:paid.view.amount,from_participant_id:paid.view.from_participant_id,to_participant_id:paid.view.to_participant_id,dates:q.dates}:null
 },
 async act(e){
  const kind=e.currentTarget.dataset.kind,view=this.card
  if(!view || this.data.busy)return
  if(kind==='copy')return wx.setClipboardData({data:view.amount})
  this.setData({busy:true,actingKind:kind,error:''})
  let failed=''
  try{
   if(this.duo)await this.duoSettle(view)
   else{
    if(!await settle.ask(view,kind))return
    try{await settle.perform({api,tripId:this.data.tripId,view,kind,dates:null,attempt:this.attempt});this.attempt=null}
    catch(err){this.attempt=err && err.code==='NETWORK_ERROR' && err.attempt?err.attempt:null;throw err}
   }
   await this.reload()
  }catch(err){failed=(err && err.message) || '操作失败，请刷新后重试';await this.reload()}
  finally{this.setData({busy:false,actingKind:''});if(failed)this.setData({error:failed})}
 },
 // The two-member steps of the day bill, for this one currency: read the
 // proposal again, confirm, send its token, and keep the key for a retry.
 async duoSettle(view){
  const p=await api.previewPayment(this.data.tripId,view.dates)
  const g=(p.groups || []).find(g=>g.currency===view.currency)
  if(!g || money.units(g.amount,g.currency)!==money.units(view.amount,view.currency))throw {message:'账单刚有变化，请刷新后再操作'}
  const recipient=!!g.offset_only || g.to_participant_id===this.currentId
  const ledger=await api.getLedger(this.data.tripId)
  const mark=(ledger.payer_marks || []).find(m=>!m.revoked_at && !m.confirmed_payment_id && !m.stale && m.currency===g.currency && money.units(m.amount,g.currency)===money.units(g.amount,g.currency) && detail.sameDates(m.dates,p.dates))
  if(!recipient && mark)return
  const content=`${view.from.name} 应付 ${view.to.name} ${g.amount} ${g.currency}。请核对已实际转账后再标记。`
  if(!await ui.confirm(content,recipient?'确认已收款':'我已付款'))return
  const pending=this.duoAttempt
  const key=pending && pending.key || settle.newKey()
  const body=pending && pending.payload || {dates:p.dates,token:p.token,currency:g.currency}
  try{
   if(recipient){if(!pending && mark)body.mark_id=mark.id;await api.markPayment(this.data.tripId,body,key)}
   else await api.markPaid(this.data.tripId,body,key)
   this.duoAttempt=null
  }catch(err){this.duoAttempt=err && err.code==='NETWORK_ERROR'?{key,payload:body}:null;throw err}
 },
 async revoke(){
  const view=this.card
  if(!view || !view.paymentId || this.data.busy)return
  const payment=(this.ledger.payments || []).find(p=>p.id===view.paymentId)
  if(!payment)return
  const affected=detail.sortedDates((payment.allocations || []).map(a=>a.date))
  if(!await ui.confirmOnce(this,'将撤销以下日期的结清：'+affected.map(d=>ui.dateTitle(d)).join('、')+'。历史转账记录仍会保留；如有后续结清依赖，需先撤销后续记录。','撤销结清？'))return
  this.setData({busy:true,error:''})
  try{this.revokeKey=this.revokeKey || settle.newKey();await api.revokePayment(this.data.tripId,payment.id,this.revokeKey);this.revokeKey='';await this.reload()}
  catch(err){await this.reload();this.setData({error:err.message || '撤销失败'})}
  finally{this.setData({busy:false})}
 },
 async revokeMark(){
  const view=this.card
  if(!view || !view.markId || this.data.busy)return
  if(!await ui.confirmOnce(this,'撤销后对方会看到这笔回到待付款。','撤销付款标记？'))return
  this.setData({busy:true,error:''})
  try{await api.revokePayerMark(this.data.tripId,view.markId);await this.reload()}
  catch(err){await this.reload();this.setData({error:err.message || '撤销失败'})}
  finally{this.setData({busy:false})}
 },
 copyBill(){
  const view=this.card
  if(!view || !view.from)return
  const dates=detail.sortedDates(view.dates),title=dates.length===1?ui.dateTitle(dates[0]):'合并结清'
  const fromName=view.from.nickname || view.from.name,toName=view.to.nickname || view.to.name
  const text=this.duo
   ?multiBill.copyBillText({tripName:this.data.name,title:dates.length>1?multiBill.dateRangeTitle(dates):title,fromName,toName,amountText:view.amountText,expenseCount:this.records.length,original:ui.originalTotals(this.records),recording:false,carryDates:(this.ledger.days || []).filter(d=>dates.includes(d.date)).flatMap(d=>(d.carry_entries || []).map(c=>c.source_date))})
   :multiBill.copyMultiBillText({tripName:this.data.name,title,dates,fromName,toName,amountText:view.amountText,ledger:this.ledger,payerId:view.from.id,currency:view.currency,rows:(this.ledger.days || []).flatMap(d=>d.transfers || []).filter((r,i,all)=>all.findIndex(x=>x.status===r.status && multiBill.sameTransfer(x,r) && x.amount===r.amount)===i).map(r=>({...r,from:{id:r.from_participant_id}})),recording:false})
  wx.setClipboardData({data:text})
 },
 // 「提醒」 shares the bill the transfer belongs to.
 onShareAppMessage(){
  const dates=detail.sortedDates((this.card && this.card.dates) || this.query.dates)
  const title=dates.length===1?ui.dateTitle(dates[0]):'合并结清'
  return {title:this.data.name+' · '+title+'账单，请核对',path:'/pages/day-bill/index?tripId='+encodeURIComponent(this.data.tripId)+(dates.length===1?'&date='+dates[0]:'&dates='+encodeURIComponent(dates.join(',')))+'&name='+encodeURIComponent(this.data.name)}
 },
})
