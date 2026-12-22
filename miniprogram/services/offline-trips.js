const QUEUE='travel:v2:pending-trips'
const LEDGER_CACHE_LIMIT=8
function read(key,fallback) {
  const value=wx.getStorageSync(key)
  return value && typeof value===typeof fallback ? value : fallback
}
function write(key,value) {
  try { wx.setStorageSync(key,value); return true } catch(_) { return false }
}
function remove(key) {
  try {
    if(typeof wx.removeStorageSync==='function') wx.removeStorageSync(key)
    else wx.setStorageSync(key,null)
  } catch(_) {}
}
function account() { return read('travel:v2:account','') }
function setAccount(id) {
  const next=String(id || '')
  if(write('travel:v2:account', next)) return
  clearLedgerCaches()
  if(!write('travel:v2:account', next)) throw {code:'STORAGE_FULL', message:'本地存储空间不足，请清理后重试'}
}
function ledgerKey(id) { return 'travel:v2:ledger:'+account()+':'+id }
function ledgerIndexKey() { return 'travel:v2:ledger-index:'+account() }
function ledgerIndex() { return read(ledgerIndexKey(),[]) }
function rememberLedgerIndex(id) {
  const next=[id,...ledgerIndex().filter(item=>item!==id)]
  write(ledgerIndexKey(), next.slice(0,LEDGER_CACHE_LIMIT))
  for(const old of next.slice(LEDGER_CACHE_LIMIT)) remove(ledgerKey(old))
}
function clearLedgerCaches() {
  for(const id of ledgerIndex()) remove(ledgerKey(id))
  write(ledgerIndexKey(),[])
  try {
    const info=typeof wx.getStorageInfoSync==='function' ? wx.getStorageInfoSync() : null
    for(const key of (info && info.keys) || []) {
      if(String(key).indexOf('travel:v2:ledger:')===0 || String(key).indexOf('travel:v2:ledger-index:')===0) remove(key)
    }
  } catch(_) {}
}
function uuid() { return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.floor(Math.random()*16);return(c==='x'?r:(r&3)|8).toString(16)}) }
function pending() { return read(QUEUE,[]).filter(t=>!t.owner_binding || t.owner_binding===account()) }
function listCachedTrips() {
  const cached=read('travel:v2:trips:'+account(),[])
  return Array.from(new Map([...cached,...pending()].map(t=>[t.id,t])).values())
}
function rememberTrips(trips) { const key='travel:v2:trips:'+account(),previous=read(key,[]);write(key,trips.map(t=>{const old=previous.find(p=>p.id===t.id)||{};return {...t,_summary:t._summary || old._summary,companion_name:t.companion_name || old.companion_name}}));return listCachedTrips() }
function enqueueTrip(name,currency,dates={},id=uuid()) {
  const trip={timezone_offset_minutes:new Date().getTimezoneOffset(),id,name:name.trim(),default_currency:currency,start_date:dates.start_date || null,end_date:dates.end_date || null,settlement_cadence:dates.settlement_cadence || 'daily',member_count:1,is_owner:true,offline:true,owner_binding:account(),created_at:new Date().toISOString()}
  const queue=read(QUEUE,[]).filter(t=>t.id!==id)
  wx.setStorageSync(QUEUE,[...queue,trip])
  return trip
}
function isLocalTrip(id) { return pending().some(t=>t.id===id) }
function localTrip(id) { return pending().find(t=>t.id===id) }
function updateDates(id,dates) {
  const trip=localTrip(id)
  if(!trip)throw Error('本地旅行不存在')
  const next={...trip,...dates}
  wx.setStorageSync(QUEUE,read(QUEUE,[]).map(t=>t.id===id?next:t))
  return next
}
let synchronization=null
function syncPending(api) {
  if(synchronization)return synchronization
  synchronization=(async()=>{
    if(!pending().length)return
    const capabilities=await api.request('/v1/capabilities').catch(()=>null)
    if(!capabilities || capabilities.client_trip_id!==true)return
    for(const trip of pending()) {
      if(!trip.owner_binding && account()) {
        trip.owner_binding=account()
        wx.setStorageSync(QUEUE,read(QUEUE,[]).map(t=>t.id===trip.id?trip:t))
      }
      try {
        await api.request('/v1/trips',{method:'POST',data:{client_id:trip.id,name:trip.name,default_currency:trip.default_currency,timezone_offset_minutes:trip.timezone_offset_minutes,...(trip.settlement_cadence==='trip'?{settlement_cadence:'trip',start_date:trip.start_date,end_date:trip.end_date}:{})}})
        if((trip.start_date || trip.end_date) && trip.settlement_cadence!=='trip')await api.request(`/v1/trips/${trip.id}`,{method:'PATCH',data:{start_date:trip.start_date,end_date:trip.end_date}})
        wx.setStorageSync(QUEUE,read(QUEUE,[]).filter(t=>t.id!==trip.id))
      } catch(error) {
        // Keep the same UUID after a lost response; the server verifies owner and payload.
        if(error.statusCode===409)wx.setStorageSync('travel:v2:sync-error','旅行同步冲突，请保留本地记录并重试')
        break
      }
    }
  })().finally(()=>{synchronization=null})
  return synchronization
}
function forgetTrip(id){const key='travel:v2:trips:'+account();write(key,read(key,[]).filter(t=>t.id!==id));write('travel:v2:home-summary:'+account(),null);remove(ledgerKey(id));write(ledgerIndexKey(),ledgerIndex().filter(item=>item!==id))}
function cacheHomeSummary(summary) { write('travel:v2:home-summary:'+account(),summary) }
function readHomeSummary() { return read('travel:v2:home-summary:'+account(),null) }
function adoptLegacyLedgers() {
  try {
    const info=typeof wx.getStorageInfoSync==='function' ? wx.getStorageInfoSync() : null
    const prefix='travel:v2:ledger:'
    for(const key of (info && info.keys) || []) {
      const text=String(key)
      if(text.indexOf(prefix)!==0 || text.indexOf('travel:v2:ledger-index:')===0) continue
      const rest=text.slice(prefix.length)
      const split=rest.indexOf(':')
      if(split<0) { remove(text); continue }
      const owner=rest.slice(0,split), id=rest.slice(split+1)
      if(!owner || !id) { remove(text); continue }
      const indexKey='travel:v2:ledger-index:'+owner
      const index=read(indexKey,[])
      if(index.indexOf(id)>=0) continue
      const next=[id,...index]
      write(indexKey, next.slice(0,LEDGER_CACHE_LIMIT))
      for(const old of next.slice(LEDGER_CACHE_LIMIT)) remove(prefix+owner+':'+old)
    }
  } catch(_) {}
}
function cacheLedger(id,ledger) {
  if(write(ledgerKey(id),ledger)) rememberLedgerIndex(id)
  else remove(ledgerKey(id))
}
function readLedger(id) { return read(ledgerKey(id),null) }
adoptLegacyLedgers()
module.exports={forgetTrip,cacheHomeSummary,readHomeSummary,account,setAccount,pending,listCachedTrips,rememberTrips,enqueueTrip,syncPending,isLocalTrip,localTrip,updateDates,cacheLedger,readLedger,clearLedgerCaches,adoptLegacyLedgers,LEDGER_CACHE_LIMIT}
