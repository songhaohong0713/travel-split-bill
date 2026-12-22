const api=require('../../services/api')
const view=require('../../services/payments-view')
const settle=require('../../services/settle-actions')
const ui=require('../../services/ledger-view')

Page({
 data:{loading:true,error:'',groups:[],receivable:null,payable:null,subtitle:'',busy:false,actingKey:'',actingKind:'',empty:false},
 onShow(){return this.load()},
 onPullDownRefresh(){return this.load().finally(()=>wx.stopPullDownRefresh&&wx.stopPullDownRefresh())},
 async load(){
  const sequence=(this.sequence||0)+1
  this.sequence=sequence
  this.setData({loading:!this.loaded,error:''})
  try{
   const [summary,trips]=await Promise.all([api.ledgerSummary(),api.listTrips()])
   if(summary.compatibilityError)throw {message:summary.compatibilityError}
   // Names and placeholder flags only for trips that have something here.
   const ids=(summary.trips||[]).filter(t=>(t.pending||[]).some(p=>p.direction!=='offset')).map(t=>t.id)
   const lists=await Promise.all(ids.map(id=>api.listTripMembers(id).catch(()=>[])))
   if(sequence!==this.sequence)return
   const result=view.build({summary,trips,membersByTrip:Object.fromEntries(ids.map((id,i)=>[id,lists[i]]))})
   this.rows=result.groups.flatMap(g=>g.rows)
   this.loaded=true
   view.showBadge(result.count)
   const incomplete=(summary.trips||[]).filter(t=>t.incomplete).length
   this.setData({loading:false,groups:result.groups,receivable:result.receivable,payable:result.payable,subtitle:result.subtitle,empty:!result.groups.length,incompleteNote:incomplete?`有 ${incomplete} 段旅行的消费需要补全，补全后才会出现在这里`:''})
  }catch(e){if(sequence!==this.sequence)return
this.setData({loading:false,error:e.message||'账款暂时无法加载，请下拉重试'})}
 },
 noop(){},
 row(e){return (this.rows||[]).find(r=>r.key===e.currentTarget.dataset.key)},
 async act(e){
  const row=this.row(e),kind=e.currentTarget.dataset.kind
  if(!row||this.data.busy)return
  if(kind==='copy')return wx.setClipboardData({data:row.amount})
  this.setData({busy:true,actingKey:row.key,actingKind:kind,error:''})
  let actionError=''
  try{
   let confirmed
   try{confirmed=await settle.ask(row.view,kind)}
   catch(err){actionError=(err&&err.message)||'确认框无法打开，请重试';return}
   if(!confirmed)return
   this.pendingActions=this.pendingActions||{}
   try{
    await settle.perform({api,tripId:row.tripId,view:row.view,kind,attempt:this.pendingActions[row.key]})
    delete this.pendingActions[row.key]
   }catch(err){
    if(err && err.code==='NETWORK_ERROR' && err.attempt) this.pendingActions[row.key]=err.attempt
    else delete this.pendingActions[row.key]
    throw err
   }
   wx.showToast&&wx.showToast({title:kind==='paid'&&!row.view.to.placeholder?'已标记付款':'已结清',icon:'success'})
   await this.load()
  }catch(err){
   actionError=(err&&err.message)||'操作失败，请刷新后重试'
   await this.load()
  }finally{
   this.setData({busy:false,actingKey:'',actingKind:''})
   if(actionError)this.setData({error:actionError})
  }
 },
 async revokeMark(e){
  const row=this.row(e)
  if(!row || !row.markId || this.data.busy)return
  if(!await ui.confirmOnce(this,'撤销后对方会看到这笔回到待付款。','撤销付款标记？'))return
  this.setData({busy:true,error:''})
  try{await api.revokePayerMark(row.tripId,row.markId)}
  catch(err){this.setData({error:err.message||'撤销失败'})}
  finally{this.setData({busy:false});await this.load()}
 },
 openTrip(e){const row=this.row(e)
if(row)wx.navigateTo({url:`/pages/trip-detail/index?tripId=${encodeURIComponent(row.tripId)}&name=${encodeURIComponent(row.tripName)}`})},
 onShareAppMessage(res){const row=res&&res.target&&this.row({currentTarget:res.target})
if(!row)return {title:'驴行迹 · 账款',path:'/pages/trips/index'}
return {title:`${row.tripName}：${row.title} ${row.amountText}，请核对`,path:`/pages/trip-detail/index?tripId=${encodeURIComponent(row.tripId)}&name=${encodeURIComponent(row.tripName)}`}},
})
