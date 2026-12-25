const api=require('../../services/api')
const receiptCache=require('../../services/receipt-preview-cache')
const form=require('../../services/expense-form')
const money=require('../../services/money')
const ui=require('../../services/ledger-view')
const {tripMemberChoices}=require('../../services/member-labels')
const multiBill=require('../../services/multi-bill')
// Recognition takes about 90 seconds at most. Counted while the page is open, so
// time spent in the background does not use it up.
const OCR_POLL_SECONDS=120
function memberPeople(next){return multiBill.people((next.memberOptions||[]).map(m=>({id:m.id,nickname:m.nickname||m.label,is_current:String(m.id)===String(next.currentMemberId)||!!m.isCurrent,is_placeholder:!!m.placeholder})),next.currentMemberId)}
// The viewer always comes first, whenever the member list is read again.
function ownFirst(choices){return choices.slice().sort((a,b)=>Number(!!b.isCurrent)-Number(!!a.isCurrent))}
function memberColor(who,id){return (who[String(id)]||{}).color||'#8F8C84'}
function convertedMoney(next,amount,approx){const target=next.settlementCurrency||'CNY';return (next.currency!==target||next.actualPaymentAmount?money.formatCodeMoney:money.formatMoney)(target,amount,{approx:!!approx})}
function memberFaces(next,rows){const who=memberPeople(next),chosen=new Set(form.sharers(next).map(m=>m.id)),byId=Object.fromEntries(rows.map(r=>[r.id,r])),empty=!String(next.amount||'').trim()
return next.memberOptions.map(m=>{const current=m.id===next.currentMemberId||!!m.isCurrent,row=byId[m.id]||{},shared=chosen.has(m.id),custom=(next.customShares||{})[m.id]
return {id:m.id,label:m.label,isCurrent:current,placeholder:!!m.placeholder,initial:Array.from(m.label||'?')[0],color:memberColor(who,m.id),payer:m.id===next.payer,shared,originalText:shared?(row.originalText||''):'不参与',convertedText:shared?(row.convertedText||''):'',shareValue:shared?(next.splitMode==='custom'?(custom||''):(empty?'':(row.amount&&row.amount!=='—'?row.amount:''))):'',custom:custom||''}}).map(f=>({...f,shareDisplay:form.grouped(f.shareValue,next.currency)}))}
// The discount and surcharge rows as shown: a type, a sign and an amount without its sign.
function adjustmentRows(next){return (next.adjustments||[]).filter(a=>!(a.raw&&a.raw.received_by)).map(a=>{const type=form.adjustmentType(a.reason),value=form.plain(a.amount).replace(/^-/,'');return {id:a.id,type:type.key,label:type.label,choose:type.sign===0,add:a.direction==='add',value,display:form.grouped(value,next.currency)}})}
// An unsaved expense gets a new time-based id on every build; comparing it would
// throw away every server preview.
function previewContent(payload){return JSON.stringify(payload,(key,value)=>key==='expense_id'?undefined:value)}
function shareSummary(next,rows){if(!String(next.amount||'').trim())return ''
const payer=next.memberOptions.find(m=>m.id===next.payer);if(!payer)return ''
const sharers=form.sharers(next),count=sharers.length
const text=r=>r.convertedAmount!=null?convertedMoney(next,r.convertedAmount,next.currency!==(next.settlementCurrency||'CNY')):(r.convertedText&&r.convertedText!=='汇率待补充'?r.convertedText:r.originalText+(next.currency!==(next.settlementCurrency||'CNY')?'（汇率待补充）':''))
const name=r=>r.id===next.currentMemberId?'你':r.label
const who=payer.id===next.currentMemberId?'你':payer.label
if(count<=1){const sole=sharers[0];if(!sole||sole.id===next.payer)return (sole||payer).label+'承担全部';const row=rows.find(r=>r.id===sole.id)||sole;return name(sole)+'承担全部，应还'+who+' '+text(row)}
const prefix=next.splitMode==='custom'?'已手动调整':next.splitMode==='items'?'按商品分摊':count+' 人平分'
const owing=rows.filter(r=>(r.shared!==false)&&r.id!==next.payer&&r.amount&&r.amount!=='0'&&r.amount!=='—')
if(!owing.length)return prefix+'，没有人需要还钱'
const same=owing.every(r=>text(r)===text(owing[0]))
return prefix+'，'+(same?owing.map(name).join('、')+(owing.length>1?'各':'')+'应还'+who+' '+text(owing[0]):owing.map(r=>name(r)+'应还'+who+' '+text(r)).join('，'))}
Page({
 data:{loading:true,tripId:'',tripName:'选择旅行',tripOptions:[],tripNames:[],tripIndex:0,tripLocked:false,expenseId:'',reading:false,canDelete:false,title:'',amount:'',currency:'CNY',currencies:Object.keys(money.CURRENCY_LABELS),currencyLabels:Object.values(money.CURRENCY_LABELS),currencyIndex:0,settlementCurrency:'CNY',actualPaymentCurrency:'CNY',actualCurrencyIndex:0,actualPaymentAmount:'',paymentToSettlementRate:'',referenceRate:'',occurredAt:'',payer:'',payerIndex:0,memberOptions:[],memberLabels:[],splitMode:'even',customShares:{},splitChanged:false,items:[],adjustments:[],showItems:false,showRate:false,focused:'',adjustmentTypes:form.ADJUSTMENT_TYPES,responsibilityRows:[],today:'',yesterday:'',dateTouched:false,dateChips:[],receiptPath:'',receiptStatus:'none',receiptError:'',receiptLoading:false,previewLoading:false,previewProgress:0,uploadingReceipt:false,receiptDate:'',receiptRecognized:false,dateFromReceipt:false,ocrStatus:'',error:'',saving:false},
 sync(changes={}){const next={...this.data,...changes},rows=form.previewRows(next),who=memberPeople(next);let convertedText='',shareNote='',effectiveRate='',itemDifferenceText='';const check=form.totalCheck(next),kept=form.filled(next);if(check&&!check.ok&&kept.items.length)itemDifferenceText=check.note;try{const target=next.settlementCurrency;if(String(next.amount||'').trim()){const actualConverted=next.actualPaymentAmount?(next.actualPaymentCurrency===target?next.actualPaymentAmount:money.convert(next.actualPaymentAmount,next.paymentToSettlementRate,target)):'';convertedText=next.currency===target&&!next.actualPaymentAmount?'':next.actualPaymentAmount || next.currency===target || (!next.rateLoading && Number(next.referenceRate)>0) ? convertedMoney(next,actualConverted||money.convert(next.amount,next.referenceRate||'1',target),true) : '汇率待补充'}if(next.actualPaymentAmount&&Number(next.amount)>0)effectiveRate=money.formatRate(money.rateFor(next.actualPaymentAmount,next.amount));shareNote=shareSummary(next,rows)}catch(_){}if(next.actualPaymentAmount&&next.actualPaymentCurrency!==next.settlementCurrency&&!(Number(next.paymentToSettlementRate)>0)){convertedText='汇率待补充';shareNote='请补充扣款币种到旅行结算币种的汇率'}if(itemDifferenceText)shareNote='商品明细'+itemDifferenceText;let referenceRateLabel=next.referenceRate || '—';try{if(next.referenceRate)referenceRateLabel=money.formatRate(next.referenceRate)}catch(_){}const dateOutside=form.dateOutsideTrip(next.occurredAt,{start_date:next.tripStartDate,end_date:next.tripEndDate});const originalAmount=next.originalPayload?form.hydrate({payload:next.originalPayload}).amount:'';const chips=form.dateChips({start_date:next.tripStartDate,end_date:next.tripEndDate},next.today);const matched=chips.find(c=>c.value===next.occurredAt);const faces=memberFaces(next,rows);this.setData({...changes,actualPaymentUnchanged:!!(next.originalPayload&&next.actualPaymentAmount&&next.amount!==originalAmount&&next.actualPaymentAmount===next.originalPayload.expenses?.[0]?.actual_payment?.amount),dateOutside,prepay:next.currency!==(next.settlementCurrency||'CNY')&&(!!next.rateAhead||(!!next.expenseId&&!!next.today&&next.occurredAt>next.today)),dateNote:form.receiptDateIssue(next),dateLabel:form.dateLabel(next.occurredAt,next.today),amountDisplay:form.grouped(next.amount,next.currency),totalCheck:check,itemsSummary:kept.items.length?kept.items.length+' 项':adjustmentRows(next).length?'优惠与加收 '+adjustmentRows(next).length+' 项':'没有添加',rateSummary:next.currency===(next.settlementCurrency||'CNY')&&!next.actualPaymentAmount?'无需换算':next.actualPaymentAmount?'按实际扣款':'1 '+next.currency+' = '+referenceRateLabel,adjustmentRows:adjustmentRows(next),adjustmentTypes:form.ADJUSTMENT_TYPES.map(t=>({...t,active:adjustmentRows(next).some(r=>r.type===t.key)})),keptAdjustments:(next.adjustments||[]).filter(a=>a.raw&&a.raw.received_by).length,referenceRateLabel,itemDifferenceText,convertedText,effectiveRate,shareNote,dateChips:chips,dateChoice:matched?matched.key:'calendar',memberCount:next.memberOptions.length,currencyIndex:Math.max(0,next.currencies.indexOf(next.currency)),actualCurrencyIndex:Math.max(0,next.currencies.indexOf(next.actualPaymentCurrency)),payerIndex:Math.max(0,next.memberOptions.findIndex(m=>m.id===next.payer)),responsibilityRows:rows.map(r=>({...r,color:memberColor(who,r.id)})),customRows:form.sharers(next).map(m=>({...m,value:(next.customShares||{})[m.id]||''})),multiMembers:next.memberOptions.length>2,faces,shareRows:faces,sharerCount:form.sharers(next).length,splitAdjusted:next.splitMode==='custom',items:(next.items||[]).map(i=>({...i,amountDisplay:form.grouped(i.amount,next.currency),ownerLabel:!i.owner||i.owner==='equal'?'平分':i.owner===next.currentMemberId?(next.memberOptions.find(m=>m.id===next.currentMemberId)||{label:'我'}).label+'的':(next.memberOptions.find(m=>m.id===i.owner)||{label:'同行人'}).label+'的'}))});this.queueAuthoritativePreview()},
 async onLoad(q){this.loadQuery=q;if(wx.setNavigationBarTitle)wx.setNavigationBarTitle({title:q.expenseId?'编辑消费':'记一笔'});const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);this.setData({today:form.dateString(),yesterday:form.dateString(yesterday),occurredAt:q.date||form.dateString(),dateTouched:!!q.date,tripLocked:!!(q.tripId||q.expenseId),expenseId:q.expenseId||'',loading:true,loadFailed:false});try{await api.ensureAuthenticated();const [rawTrips,summary,calculationVersion]=await Promise.all([api.listTrips(),api.ledgerSummary().catch(()=>({trips:[]})),typeof api.calculationVersion==='function'?api.calculationVersion():'v2']);this.setData({calculationVersion});const trips=rawTrips.map(t=>({...t,latest_expense_date:((summary.trips||[]).find(d=>d.id===t.id)||{}).latest_expense_date}));this.setData({tripOptions:trips,tripNames:trips.map(t=>t.name)});const trip=trips.find(t=>t.id===q.tripId)||form.defaultTrip(trips,form.dateString());if(!trip){this.setData({error:'请先新建一段旅行'});return}await this.selectTrip(trip,{editing:!!q.expenseId,keepDate:!!q.date});if(q.expenseId){const records=this.tripRecordsTripId===trip.id?this.tripRecords:await api.listExpenses(trip.id),record=records.find(r=>r.id===q.expenseId);if(!record)throw Error('消费记录不存在');this.sync({...form.hydrate(record),financialChanged:false,dateTouched:true,canDelete:form.canDelete(record,{isCreator:this.data.currentCreator,memberId:this.data.currentMemberId})});const loaded=form.filled(this.data);if(loaded.adjustments.length&&loaded.items.length<=1)this.setData({showItems:true});this.setData({receiptPath:''});this.loadReceipt()}const app=getApp(),path=app.globalData.pendingReceiptPath||q.receiptPath;app.globalData.pendingReceiptPath='';if(path)this.startOcr(path);else if(q.receipt==='1')this.chooseReceipt()}catch(e){this.setData({loadFailed:true,error:e.message||'加载失败，请重试'})}finally{this.sync({loading:false})}},
 async onShow(){
  if(this.data.loading||!this.data.tripId||typeof api.listTripMembers!=='function')return;
  const tripId=this.data.tripId,sequence=(this.memberSequence||0)+1;this.memberSequence=sequence;
  try{const members=await api.listTripMembers(tripId);if(this.stopped||tripId!==this.data.tripId||sequence!==this.memberSequence)return;const labels=ownFirst(tripMemberChoices(members));this.sync({memberOptions:labels,memberLabels:labels.map(m=>m.label)})}catch(_){/* Keep the current form and retry names on the next entry. */}
 },
 retryLoad(){return this.onLoad(this.loadQuery || {})},
 async selectTrip(trip,loadOptions={}){
  this.setData({tripId:trip.id,tripName:trip.name,tripStartDate:trip.start_date||'',tripEndDate:trip.end_date||'',tripCadence:trip.settlement_cadence||'',tripIndex:this.data.tripOptions.findIndex(t=>t.id===trip.id),tripOngoing:ui.inProgress(trip),error:''});
  let currencyReadFailed=false;
  const [members,records]=await Promise.all([api.listTripMembers(trip.id),typeof api.listExpenses==='function'?api.listExpenses(trip.id).catch(()=>{currencyReadFailed=true;return []}):Promise.resolve([])]);
  this.tripRecords=records;this.tripRecordsTripId=trip.id;
  const current=members.find(m=>m.is_current)||members[0],options=ownFirst(tripMemberChoices(members)),recent=form.latestCurrency(records),currency=this.data.currencies.includes(recent)?recent:trip.default_currency||'CNY';
  const occurredAt=loadOptions.keepDate||loadOptions.editing||this.data.dateTouched?this.data.occurredAt:form.defaultOccurredAt(trip,this.data.today||form.dateString());
  this.sync({participantIds:options.map(m=>m.id),memberOptions:options,memberLabels:options.map(m=>m.label),payer:current&&String(current.id)||'',currentMemberId:current&&String(current.id),currentCreator:!!trip.is_owner||!!(current&&current.is_owner),currency,settlementCurrency:trip.default_currency||'CNY',actualPaymentCurrency:trip.default_currency||'CNY',customShares:{},occurredAt,currencyDefaultHint:currencyReadFailed?'未取得最近消费币种，请确认币种':''});
  if(!loadOptions.editing)this.refreshRate();
 },
 async onTrip(e){if(this.data.expenseId||this.data.tripLocked)return;const trip=this.data.tripOptions[Number(e.detail.value)];if(trip)try{await this.selectTrip(trip);this.markDirty()}catch(err){this.setData({error:err.message||'成员加载失败'})}},
 onFocus(e){this.setData({focused:e.currentTarget.dataset.focus||''})},
 onBlur(e){if(this.data.focused===(e.currentTarget.dataset.focus||''))this.setData({focused:''})},
 onField(e){this.markDirty();const field=e.currentTarget.dataset.field,value=field==='title'?e.detail.value:form.plain(e.detail.value),changes={[field]:value};if(field!=='title')changes.financialChanged=true;if(field==='amount'&&this.data.items.length===1&&!this.data.showItems)changes.items=this.data.items.map(i=>({...i,amount:form.decimal(form.units(value||'0',this.data.currency)-form.itemizedUnits({...this.data,items:this.data.items.map(x=>({...x,amount:'0'}))}),this.data.currency)}));if(field==='referenceRate'){changes.referenceRateSource='manual';changes.rateStatus='手动汇率'}this.sync(changes)},
 onCurrency(e){this.markDirty();this.sync({financialChanged:true,currency:this.data.currencies[Number(e.detail.value)]});this.refreshRate()},
 onActualCurrency(e){this.markDirty();this.sync({financialChanged:true,paymentToSettlementRate:'',paymentToSettlementRateSource:'',actualPaymentCurrency:this.data.currencies[Number(e.detail.value)]})},
 onPayer(e){this.markDirty();this.sync({financialChanged:true,payer:this.data.memberOptions[Number(e.detail.value)].id})},
 noop(){},
 pickPayer(e){this.markDirty();this.sync({financialChanged:true,payer:e.currentTarget.dataset.id})},
 toggleSharer(e){if(this.data.memberOptions.length<=2)return;const id=e.currentTarget.dataset.id,chosen=form.sharers(this.data).map(m=>m.id),next=chosen.includes(id)?chosen.filter(x=>x!==id):this.data.memberOptions.map(m=>m.id).filter(x=>x===id||chosen.includes(x))
if(!next.length)return wx.showToast&&wx.showToast({title:'至少保留一人',icon:'none'})
this.markDirty()
const custom=this.data.splitMode==='custom'?form.previewRows({...this.data,participantIds:next,splitMode:'even',splitChanged:true}).filter(r=>r.shared).reduce((o,r)=>({...o,[r.id]:r.amount}),{}):this.data.customShares
this.sync({participantIds:next,splitMode:this.data.splitMode==='custom'?'even':this.data.splitMode,splitChanged:true,financialChanged:true,customShares:custom})},
 onSplit(e){this.markDirty();const mode=e.currentTarget.dataset.mode;this.sync({splitMode:mode,splitChanged:true,customShares:Object.fromEntries(this.data.responsibilityRows.map(r=>[r.id,r.amount==='—'||r.amount===''?'':r.amount])),showItems:mode==='items'||this.data.showItems})},
 restoreEven(){this.markDirty();this.sync({splitMode:'even',splitChanged:true,financialChanged:true,customShares:{}})},
 onCustomAmount(e){this.markDirty();const id=e.currentTarget.dataset.id,base=this.data.splitMode==='custom'?this.data.customShares:Object.fromEntries(this.data.responsibilityRows.map(r=>[r.id,r.amount==='—'||r.amount===''?'':r.amount])),shares={...base,[id]:form.plain(e.detail.value)}
const chosen=form.sharers(this.data).map(m=>m.id),last=chosen.filter(x=>x!==id).pop()
try{const rest=form.units(this.data.amount||'0',this.data.currency)-chosen.filter(x=>x!==last).reduce((n,x)=>n+form.units(shares[x]||'0',this.data.currency),BigInt(0));if(last)shares[last]=form.decimal(rest>BigInt(0)?rest:BigInt(0),this.data.currency)}catch(_){/* Keep what was typed until it parses. */}
this.sync({splitMode:'custom',splitChanged:true,financialChanged:true,customShares:shares})},
 quickDate(e){this.changeDate(e.currentTarget.dataset.value)},
 onDate(e){this.changeDate(e.detail.value)},
 changeDate(value){this.markDirty();this.sync({occurredAt:value,dateTouched:true,dateFromReceipt:!!this.data.receiptDate&&value===this.data.receiptDate});return this.refreshRate()},
 toggleItems(){this.setData({showItems:!this.data.showItems})},
 toggleRate(){this.setData({showRate:!this.data.showRate})},
 addItem(){this.markDirty();this.sync({splitMode:'items',splitChanged:this.data.splitChanged || this.data.splitMode!=='items',financialChanged:true,showItems:true,items:[...this.data.items,{id:`item-${Date.now()}`,name:'',amount:this.data.items.length?'':this.data.amount,owner:'equal'}]})},
 onItem(e){this.markDirty();const {id,field}=e.currentTarget.dataset;this.sync({financialChanged:field==='amount' || !!this.data.financialChanged,items:this.data.items.map(i=>i.id===id?{...i,[field]:field==='amount'?form.plain(e.detail.value):e.detail.value}:i)})},
 itemCustom(e){this.markDirty();const owners=['equal',...this.data.memberOptions.map(m=>m.id)];this.sync({financialChanged:true,items:this.data.items.map(i=>i.id===e.currentTarget.dataset.id?{...i,owner:owners[(owners.indexOf(i.owner||'equal')+1)%owners.length],ownerChanged:true}:i)})},
 removeItem(e){this.markDirty();this.sync({financialChanged:true,items:this.data.items.filter(i=>i.id!==e.currentTarget.dataset.id)})},
 // One tap on a type adds a row of that type; its sign follows the type.
 addAdjustment(e){this.markDirty();const type=form.adjustmentType(e&&e.currentTarget&&e.currentTarget.dataset.type||'discount');this.sync({showItems:true,adjustments:[...this.data.adjustments,{id:`adjustment-${Date.now()}`,amount:'',direction:type.sign>0?'add':'discount',reason:type.key}]})},
 onAdjustment(e){this.markDirty();this.sync({adjustments:this.data.adjustments.map(a=>{if(a.id!==e.currentTarget.dataset.id)return a;const value=form.plain(e.detail.value).replace(/^-/,'');return {...a,amount:value?(a.direction==='add'?'':'-')+value:''}})})},
 // Only 「其他」 and older rows without a known type can change sign.
 adjustmentDirection(e){const id=e.currentTarget.dataset.id,row=this.data.adjustments.find(a=>a.id===id);if(!row||form.adjustmentType(row.reason).sign!==0)return;this.markDirty();const direction=e.currentTarget.dataset.direction||(row.direction==='add'?'discount':'add'),value=form.plain(row.amount).replace(/^-/,'');this.sync({adjustments:this.data.adjustments.map(a=>a.id===id?{...a,direction,amount:value?(direction==='add'?'':'-')+value:''}:a)})},
 removeAdjustment(e){this.markDirty();this.sync({adjustments:this.data.adjustments.filter(a=>a.id!==e.currentTarget.dataset.id)})},
 async refreshRate(){const sequence=(this.rateSequence||0)+1;this.rateSequence=sequence;const {currency,settlementCurrency,occurredAt}=this.data;this.sync({savedRateLabel:'',rateError:'',referenceRate:'',referenceRateSource:'',rateLoading:currency!==settlementCurrency});if(currency===settlementCurrency){this.sync({referenceRate:'1',rateLoading:false,rateAhead:false,referenceRateSource:'same-currency',rateStatus:'同币种无需换算'});return}try{const q=await api.getExchangeRate(occurredAt,currency,settlementCurrency,this.data.tripId);if(sequence!==this.rateSequence||this.stopped)return;const ahead=!!q.rate_date&&q.rate_date<occurredAt,kept=ahead&&this.keptRate(currency,q.rate_date);if(kept)this.sync({referenceRate:kept.rate,referenceRateSource:kept.source,rateLoading:false,rateAhead:true,rateStatus:form.savedRateStatus(kept.source)});else if(ahead)this.sync({referenceRate:q.rate,referenceRateSource:'prepaid:'+q.rate_date,rateLoading:false,rateAhead:true,rateStatus:'消费日未到，按'+(q.rate_date===this.data.today?'今天（'+form.prepaidDay('prepaid:'+q.rate_date)+'）':' '+form.prepaidDay('prepaid:'+q.rate_date)+' ')+'参考汇率 '+money.formatRate(q.rate)});else this.sync({referenceRate:q.rate,referenceRateSource:q.provider,rateLoading:false,rateAhead:false,rateStatus:`参考汇率 · ${q.effective_date}`})}catch(e){if(sequence===this.rateSequence){this.savedRate=(this.tripRecords||[]).slice().reverse().flatMap(r=>(r.payload?.expenses||[]).map(b=>({bill:b,date:r.occurred_at,target:b.settlement_currency||r.payload.settlement_currency}))).find(r=>r.bill.items?.[0]?.amount.currency===currency&&r.target===settlementCurrency&&Number(r.bill.reference_rate)>0&&!r.bill.actual_payment);this.sync({rateAhead:!!this.data.today&&occurredAt>this.data.today,referenceRate:'',rateLoading:false,savedRateLabel:this.savedRate?'使用 '+this.savedRate.date+' 已保存汇率 '+money.formatRate(this.savedRate.bill.reference_rate):'',rateError:e.statusCode>=500?'服务暂不可用（HTTP '+e.statusCode+'）':e.message||'网络请求失败',rateStatus:'参考汇率获取失败：'+(e.message||'网络请求失败')})}}},
 // A saved expense keeps its rate while its day is still ahead: only another
 // currency, or a day that has come, asks for a new one.
 // A rate fetched for the expense's first day, once that day has come, is the
 // rate of that day: the day is saved with it so the label never says another.
 keptRate(currency,rateDate){const old=((this.data.originalPayload||{}).expenses||[])[0];if(!(this.data.expenseId&&old&&old.reference_rate&&!old.actual_payment&&this.data.originalCurrency===currency))return null;const source=old.reference_rate_source||'',first=this.data.originalOccurredAt;return {rate:old.reference_rate,source:source&&source!=='manual'&&!/^(prepaid|saved-expense):/.test(source)&&first&&first<=rateDate?'prepaid:'+first:source}},
 useSavedRate(){if(!this.savedRate||!this.data.savedRateLabel)return;this.rateSequence=(this.rateSequence||0)+1;this.sync({referenceRate:this.savedRate.bill.reference_rate,referenceRateSource:'saved-expense:'+this.savedRate.date,rateLoading:false,rateError:'',savedRateLabel:'',rateStatus:'沿用 '+this.savedRate.date+' 已保存汇率（非消费日参考），请核对'})},
 queueAuthoritativePreview(){
  if(typeof api.previewSettlement!=='function' || this.data.loading || !this.data.tripId)return
  if(this.previewTimer)clearTimeout(this.previewTimer)
  this.previewTimer=setTimeout(()=>this.refreshAuthoritativePreview(),180)
 },
 async refreshAuthoritativePreview(){
  if(form.validate(this.data))return
  const payload=form.buildPayload(this.data), key=previewContent(payload)
  this.previewKey=key
  try{
    const result=await api.previewSettlement(this.data.tripId,payload)
    if(this.stopped || this.previewKey!==key || previewContent(form.buildPayload(this.data))!==key)return
    const target=payload.settlement_currency
    const group=(result.groups || []).find(g=>g.currency===target)
    if(!group)return
    const rows=this.data.responsibilityRows.map(row=>{
      const amount=group.responsibility_by_participant[row.id]?.amount
      if(amount==null||this.data.focused==='share:'+row.id)return row
      // Without a conversion the row shows the share itself, so it must be the server's.
      if(this.data.currency===target&&!this.data.actualPaymentAmount)return row.shared===false?row:{...row,amount,originalText:money.formatMoney(target,amount),convertedAmount:amount,convertedText:''}
      return {...row,convertedAmount:amount,convertedText:convertedMoney(this.data,amount,this.data.currency!==target)}
    })
    this.setData({responsibilityRows:rows,shareRows:memberFaces(this.data,rows),faces:memberFaces(this.data,rows),shareNote:shareSummary(this.data,rows)})
  }catch(_){/* Server remains authoritative at save; incomplete previews stay local. */}
 },
 chooseReceipt(){if(this.data.uploadingReceipt||this.data.saving)return;if(!this.data.tripId){this.setData({error:'请先选择旅行'});return}wx.chooseMedia({count:1,mediaType:['image'],success:r=>{const path=r.tempFiles[0].tempFilePath;if(this.data.expenseId)this.uploadReceiptAttachment(path);else this.startOcr(path)}})},
 retryReceiptUpload(){if(!this.data.uploadingReceipt&&!this.data.reading&&this.data.receiptPath&&!this.data.receiptJobId)return this.startOcr(this.data.receiptPath)},
 async uploadReceiptAttachment(path){
  if(this.data.uploadingReceipt||this.data.saving)return;
  this.receiptReadSequence=(this.receiptReadSequence||0)+1;this.setData({uploadingReceipt:true,receiptLoading:false,receiptError:''});
  try{const job=await api.uploadReceipt(this.data.tripId,path,{recognize:false});if(this.stopped)return;receiptCache.remove(this.data.tripId+'/'+this.data.expenseId);this.markDirty(true);this.setData({receiptJobId:job.id,receiptPath:path,receiptStatus:'available',receiptError:'',receiptAttachmentPending:true,receiptOnlyChanged:!this.formEdited})}
  catch(e){if(!this.stopped)this.setData({receiptError:e.message||'小票图片保存失败，请重试'})}
  finally{if(!this.stopped)this.setData({uploadingReceipt:false})}
 },
 async loadReceipt(){
  if(!this.data.expenseId||!this.data.receiptJobId){this.setData({receiptStatus:'none',receiptLoading:false});return null}
  const sequence=(this.receiptReadSequence||0)+1;this.receiptReadSequence=sequence;this.setData({receiptLoading:true,receiptError:''});
  try{const result=await api.getExpenseReceipt(this.data.tripId,this.data.expenseId);if(this.stopped||sequence!==this.receiptReadSequence)return null;this.setData({receiptStatus:result.status});return result}
  catch(e){if(!this.stopped&&sequence===this.receiptReadSequence)this.setData({receiptStatus:'unavailable',receiptError:e.message||'小票原图暂时无法读取，请重试'});return null}
  finally{if(!this.stopped&&sequence===this.receiptReadSequence)this.setData({receiptLoading:false})}
 },
 stopOcrProgress(){if(this.ocrProgressTimer)clearInterval(this.ocrProgressTimer);this.ocrProgressTimer=null;this.setData({reading:false})},
 continueManual(){this.ocrGeneration=(this.ocrGeneration||0)+1;if(this.ocrTimer)clearTimeout(this.ocrTimer);this.stopOcrProgress();this.setData({ocrStatus:'已切换手动录入'})},
 // A result may have arrived since polling stopped, so look once before sending
 // the image again.
 async retryOcr(){
  const {receiptJobId:id,receiptPath:path}=this.data;
  if(!id||!path||this.data.reading||this.data.uploadingReceipt||this.data.saving)return;
  const generation=(this.ocrGeneration||0)+1;this.ocrGeneration=generation;
  this.setData({reading:true,ocrRetryable:false,ocrElapsed:0,ocrStage:'正在查询识别结果',ocrStatus:''});
  const job=await api.getReceiptJob(id).catch(()=>null);
  if(this.stopped||generation!==this.ocrGeneration)return;
  if(job&&(job.status==='needs_review'||job.status==='completed')){this.markDirty();this.stopOcrProgress();return this.applyCandidates(job.candidates||[])}
  return this.startOcr(path);
 },
 expireOcr(){
  this.ocrGeneration=(this.ocrGeneration||0)+1;if(this.ocrTimer)clearTimeout(this.ocrTimer);
  this.stopOcrProgress();this.setData({ocrRetryable:true,ocrStatus:'识别超时，可重试或手动填写'});
 },
 async startOcr(path){
  // Retrying must not lose a receipt that is already stored.
  const stored=this.data.receiptPath===path?this.data.receiptJobId:'';
  this.ocrPolledSeconds=null;this.markDirty();const generation=(this.ocrGeneration||0)+1;this.ocrGeneration=generation;
  if(this.ocrTimer)clearTimeout(this.ocrTimer);this.stopOcrProgress();this.ocrStartedAt=Date.now();
  this.setData({receiptPath:path,receiptJobId:'',uploadingReceipt:true,receiptStatus:'none',receiptAttachmentPending:false,receiptError:'',reading:true,receiptRecognized:false,ocrRetryable:false,ocrElapsed:0,ocrStage:'正在上传小票',ocrStatus:''});
  this.ocrProgressTimer=setInterval(()=>{if(this.stopped||generation!==this.ocrGeneration)return;this.setData({ocrElapsed:Math.floor((Date.now()-this.ocrStartedAt)/1000)});if(this.ocrPolledSeconds!=null&&++this.ocrPolledSeconds>=OCR_POLL_SECONDS)this.expireOcr()},1000);
  try{const job=await api.uploadReceipt(this.data.tripId,path);if(this.stopped)return;if(this.data.receiptPath===path)this.setData({receiptJobId:job.id,receiptStatus:'available',uploadingReceipt:false});if(generation!==this.ocrGeneration)return;this.setData({ocrStage:'小票已上传，等待识别'});this.ocrPolledSeconds=0;await this.pollOcr(job.id,generation)}
  catch(e){if(!this.stopped&&this.data.receiptPath===path)this.setData({receiptError:e.message||'小票图片保存失败，请重试',...(stored?{receiptJobId:stored,receiptStatus:'available',ocrRetryable:true}:{})});if(generation===this.ocrGeneration){this.stopOcrProgress();this.setData({ocrStatus:'小票上传失败，可重试或手动填写'})}}
  finally{if(!this.stopped&&this.data.receiptPath===path)this.setData({uploadingReceipt:false})}
 },
 async pollOcr(id,generation=this.ocrGeneration){
  try{const job=await api.getReceiptJob(id);if(this.stopped||generation!==this.ocrGeneration)return;
   if(job.status==='needs_review'||job.status==='completed'){this.stopOcrProgress();await this.applyCandidates(job.candidates||[]);return}
   if(job.status==='queued'||job.status==='processing'){this.setData({ocrStage:job.status==='queued'?'小票已上传，排队等待识别':'正在识别商品和日期'});this.ocrTimer=setTimeout(()=>this.pollOcr(id,generation),1500);return}
   this.stopOcrProgress();this.setData({ocrRetryable:true,ocrStatus:'识别失败，可重试或手动填写'})
  }catch(_){if(generation===this.ocrGeneration){this.stopOcrProgress();this.setData({ocrRetryable:true,ocrStatus:'识别状态查询失败，可重试或手动填写'})}}
 },
 async confirmReceiptDate(){
  const d=this.data;if(!form.receiptDateNeedsChoice(d))return true;
  const key=d.tripId+':'+d.occurredAt;if(this.receiptDateAcknowledgement===key)return true;
  this.setData({dateDecisionPending:true});
  try{const decision=await new Promise(resolve=>{if(!wx.showModal)return resolve(null);wx.showModal({title:d.tripStartDate||d.tripEndDate?'小票日期不在行程内':'请核对小票年份',content:'小票日期 '+d.receiptDate+(d.tripStartDate||d.tripEndDate?'，行程 '+(d.tripStartDate||'未设开始')+' 至 '+(d.tripEndDate||'未设结束'):'，今天 '+d.today)+'。请选择本笔消费日期。',confirmText:'用今天',cancelText:'保留日期',success:r=>resolve(r.confirm?'today':'receipt'),fail:()=>resolve(null)})});
   if(!decision){this.setData({error:'请确认消费日期后再保存'});return false}
   if(decision==='today')await this.changeDate(this.data.today || form.dateString());else this.receiptDateAcknowledgement=key;
   return true;
  }finally{this.setData({dateDecisionPending:false})}
 },
 async applyCandidates(candidates){const metadata=candidates.find(c=>c.merchant||c.occurred_at)||{},currency=(candidates.find(c=>this.data.currencies.includes(c.currency))||{}).currency||this.data.currency;const items=candidates.filter(c=>Number(c.amount)>0).map((c,index)=>({id:`ocr-${index}`,name:c.translated_text||c.source_text||'消费',amount:String(c.amount),owner:'equal'})),total=candidates.find(c=>c.total_amount||c.total);this.sync({splitMode:items.length>1?'items':'even',splitChanged:true,financialChanged:true,receiptRecognized:true,receiptDate:metadata.occurred_at||'',dateFromReceipt:!!metadata.occurred_at,dateTouched:!!metadata.occurred_at||this.data.dateTouched,title:metadata.merchant||this.data.title,occurredAt:metadata.occurred_at||this.data.occurredAt,items,amount:String(total&&(total.total_amount||total.total)||form.decimal(items.reduce((s,i)=>s+form.units(i.amount,currency),BigInt(0)),currency)),currency,ocrRetryable:false,ocrStatus:'已识别，请核对金额和日期'});await this.confirmReceiptDate();if(!metadata.occurred_at || this.data.occurredAt===metadata.occurred_at)this.refreshRate()},
 onUnload(){this.stopped=true;this.receiptReadSequence=(this.receiptReadSequence||0)+1;this.ocrGeneration=(this.ocrGeneration||0)+1;if(this.ocrProgressTimer)clearInterval(this.ocrProgressTimer);if(this.ocrTimer)clearTimeout(this.ocrTimer);if(this.previewTimer)clearTimeout(this.previewTimer)},
 markDirty(attachmentOnly=false){if(!attachmentOnly){this.formEdited=true;this.setData({receiptOnlyChanged:false})}if(wx.enableAlertBeforeUnload)wx.enableAlertBeforeUnload({message:'这笔消费还未保存，确定离开？'})},
 clearGuard(){if(wx.disableAlertBeforeUnload)wx.disableAlertBeforeUnload()},
 receiptAccount(){return typeof wx.getStorageSync==='function'?String(wx.getStorageSync('travel:v2:account')||''):''},
 async previewReceipt(){
  if(this.data.receiptLoading||this.data.uploadingReceipt||this.data.previewLoading)return;
  const job=this.data.receiptJobId,account=this.receiptAccount(),scope=this.data.tripId+'/'+this.data.expenseId;
  receiptCache.forAccount(account);this.setData({previewLoading:true,previewProgress:0,receiptError:''});
  const active=()=>!this.stopped&&job===this.data.receiptJobId&&account===this.receiptAccount();
  const decode=path=>new Promise((resolve,reject)=>wx.getImageInfo({src:path,success:resolve,fail:()=>reject({message:'原图未能完整读取，请重试下载'})}));
  try{
   let path=this.data.receiptPath,info;
   if(!path){
    const metadata=await api.getExpenseReceipt(this.data.tripId,this.data.expenseId);
    if(account!==this.receiptAccount())throw {message:'登录账号已变更，请重新打开账单'};
    if(!active())return;
    if(metadata.status!=='available'){receiptCache.remove(scope);throw {code:'RECEIPT_IMAGE_MISSING',message:'原图不存在，请重新上传小票'}}
    const version=job;
    path=receiptCache.get(account,scope,version);
    if(path){try{info=await decode(path)}catch(_){receiptCache.remove(scope);path=''}}
    if(!path){
     path=await api.downloadExpenseReceipt(this.data.tripId,this.data.expenseId,p=>{if(active())this.setData({previewProgress:Math.max(0,Math.min(100,Number(p.progress)||0))})});
     if(account!==this.receiptAccount())throw {message:'登录账号已变更，请重新打开账单'};
     if(!active())return;
     info=await decode(path);
     if(!active())return;
     receiptCache.put(account,scope,version,path);
    }
   }else info=await decode(path);
   if(!active())return;
   wx.previewImage({current:info.path||path,urls:[info.path||path],fail:()=>{receiptCache.remove(scope);if(!this.stopped)this.setData({receiptError:'原图暂时无法打开，请重试'})}});
  }catch(e){
   if([401,403,404].includes(e.statusCode)||e.code==='RECEIPT_IMAGE_MISSING')receiptCache.remove(scope);
   receiptCache.forAccount(this.receiptAccount());
   if(!this.stopped)this.setData({receiptError:e.message||'原图暂时无法下载，请重试',...(e.code==='RECEIPT_IMAGE_MISSING'?{receiptStatus:'missing'}:{})});
  }finally{if(!this.stopped)this.setData({previewLoading:false})}
 },
 returnSource(options={}){
  this.clearGuard();const moved=!options.deleted && !!(this.data.expenseId&&this.data.originalOccurredAt&&this.data.originalOccurredAt!==this.data.occurredAt);
  const fallback=()=>wx.redirectTo({url:(moved || options.deleted)?ui.tripUrl({id:this.data.tripId,name:this.data.tripName,default_currency:this.data.settlementCurrency}):`/pages/day-bill/index?tripId=${encodeURIComponent(this.data.tripId)}&date=${encodeURIComponent(this.data.occurredAt)}&name=${encodeURIComponent(this.data.tripName)}`});
  if(wx.showToast)wx.showToast({title:options.deleted?'已删除消费':moved?'已移到 '+ui.dateTitle(this.data.occurredAt):this.data.expenseId?'已保存修改':'已保存',icon:moved?'none':'success'});
  if(moved || options.deleted){const pages=typeof getCurrentPages==='function'?getCurrentPages():[],index=pages.map(p=>p.route==='pages/trip-detail/index'&&p.data.tripId===this.data.tripId).lastIndexOf(true);if(index>=0&&index<pages.length-1&&wx.navigateBack)wx.navigateBack({delta:pages.length-1-index,fail:fallback});else fallback();return}
  if(wx.navigateBack)wx.navigateBack({delta:1,fail:fallback});else fallback();
 },
 // Opens the part of the page the message is about and scrolls to it.
 showProblem(problem){const open=problem.section==='items'||problem.section==='adjustments'?{showItems:true}:problem.section==='rate'?{showRate:true}:{};this.setData({error:problem.message,...open},()=>{if(!problem.section||!wx.pageScrollTo)return;wx.pageScrollTo({selector:problem.section==='items'&&problem.index>=0?'#item-row-'+problem.index:problem.section==='adjustments'?'#adjustment-row-'+problem.index:problem.section==='rate'?'#rate-panel':'#items-panel',offsetTop:-120,duration:200})})},
 async save(){if(this.data.saving||this.data.uploadingReceipt||this.data.reading||this.data.dateDecisionPending)return;if(!await this.confirmReceiptDate() || this.data.saving||this.data.uploadingReceipt||this.data.reading)return;const problem=form.problem(this.data);if(problem){this.showProblem(problem);return}this.setData({saving:true,error:''});try{if(!this.data.expenseId&&!this.draftKey){this.draftKey='xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const n=Math.floor(Math.random()*16);return(c==='x'?n:(n&3)|8).toString(16)});this.setData({draftBillId:this.draftKey})}const d=this.data,payload=form.buildPayload(d);if(d.expenseId)await api.updateExpense(d.tripId,d.expenseId,d.revision,d.occurredAt,payload);else {await api.createExpense(d.tripId,d.occurredAt,payload,this.draftKey);this.draftKey=null;this.setData({draftBillId:''});}this.clearGuard();this.returnSource()}catch(e){if(e.code==='IDEMPOTENCY_KEY_REUSED'&&e.expense_id){this.clearGuard();if(wx.showToast)wx.showToast({title:'上一次已保存',icon:'none'});const url=`/pages/expense/index?tripId=${encodeURIComponent(this.data.tripId)}&expenseId=${encodeURIComponent(e.expense_id)}&date=${encodeURIComponent(e.occurred_at||this.data.occurredAt)}&name=${encodeURIComponent(this.data.tripName||'')}`;if(wx.redirectTo){this.draftKey=null;this.setData({draftBillId:'',error:''});wx.redirectTo({url})}else this.setData({error:'上一次已保存'})}else this.setData({error:e.message||'保存失败，请重试'})}finally{this.setData({saving:false})}},
 async deleteExpense(){
  if(!this.data.canDelete||this.data.deleting||this.data.saving)return;
  const confirmed=await new Promise(resolve=>wx.showModal({title:'删除这笔消费？',content:'删除后当天账单会重新计算。',success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
  if(!confirmed||this.data.deleting)return;this.setData({deleting:true,error:''});
  try{await api.deleteExpense(this.data.tripId,this.data.expenseId);this.returnSource({deleted:true})}catch(e){this.setData({error:e.message||'删除失败'})}finally{this.setData({deleting:false})}
 }
})
