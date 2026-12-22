const app = getApp()
let authenticationPromise = null

function authorizationHeader() {
  const accessToken = wx.getStorageSync("access_token")
  return { Authorization: accessToken ? `Bearer ${accessToken}` : "" }
}

function callBody(data) {
  if (typeof data !== "string") return data
  try { return JSON.parse(data) } catch (_) { return undefined }
}

function cloudEnvId() {
  const env = app.globalData.cloudEnvId
  if (!env || String(env).indexOf("REPLACE_") === 0) {
    throw { code: "CLOUD_ENV_UNSET", message: "云环境未配置，请先填写环境 ID" }
  }
  return env
}

function isNetworkFailure(error) {
  if (!error) return false
  const errMsg = String(error.errMsg || error.message || "")
  const errCode = error.errCode ?? error.errno
  // Only explicit timeout or disconnect counts as offline. A bare
  // "callContainer:fail" is also what a wrong env id or service name returns.
  // 102002: callContainer request timeout.
  // https://developers.weixin.qq.com/miniprogram/dev/wxcloudservice/wxcloudrun/src/development/call/faq.html
  // errno 5: WeChat client timeout. errno 600001 / -1 appear on some
  // callContainer network failures; keep them only with a timeout/network message
  // or when the code itself is the documented timeout.
  if (errCode === 102002 || errCode === 5) return true
  return /timeout|timed out|network|net::|ERR_|连接失败|网络不可用|offline|断开/i.test(errMsg)
}

function callFailure(error) {
  const errMsg = String((error && (error.errMsg || error.message)) || "")
  if (isNetworkFailure(error)) {
    return {
      code: "NETWORK_ERROR",
      message: /timeout|timed out/i.test(errMsg) ? "网络超时，请稍后重试" : "网络不可用，请稍后重试",
      errMsg
    }
  }
  return { code: "REQUEST_FAILED", message: errMsg || "请求未完成", errMsg }
}

function rawRequest(path, options = {}) {
  return new Promise((resolve, reject) => {
    let env
    try { env = cloudEnvId() } catch (error) { reject(error); return }
    try {
      wx.cloud.callContainer({
        config: { env },
        path,
        method: options.method || "GET",
        data: options.data,
        timeout: 15000,
        header: {
          "X-Client-Timezone-Offset": String(new Date().getTimezoneOffset()),
          ...authorizationHeader(),
          ...(options.header || {}),
          "X-WX-SERVICE": app.globalData.cloudService || "travel-split-api"
        },
        success(response) {
          const body = callBody(response.data)
          if (response.statusCode >= 200 && response.statusCode < 300) return resolve(body && body.data)
          reject({ ...(body && body.error || { code: "REQUEST_FAILED", message: "请求未完成" }), statusCode: response.statusCode })
        },
        fail(error) { reject(callFailure(error)) }
      })
    } catch (error) { reject(error) }
  })
}

function writeTokens(tokens) {
  wx.setStorageSync("access_token", tokens.access_token)
  wx.setStorageSync("refresh_token", tokens.refresh_token)
}

function tokenAccount(tokens) {
  try {
    const encoded=tokens.access_token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')
    const bytes=new Uint8Array(wx.base64ToArrayBuffer(encoded+'='.repeat((4-encoded.length%4)%4)))
    return String(JSON.parse(Array.from(bytes).map(n=>String.fromCharCode(n)).join('')).sub || '')
  } catch (_) { return '' }
}

function storeTokens(tokens) {
  const offline=require('./offline-trips')
  if (typeof wx.base64ToArrayBuffer === 'function') {
    const previousAccount=String(wx.getStorageSync('travel:v2:account') || ''),nextAccount=tokenAccount(tokens)
    if (previousAccount !== nextAccount) {
      // Drop the old login first. If storage then runs out, the next start signs
      // in again instead of using one account's token with the other's data.
      wx.removeStorageSync('access_token')
      wx.removeStorageSync('refresh_token')
      offline.setAccount(nextAccount)
      require('./receipt-preview-cache').forAccount(nextAccount)
    }
  }
  try { writeTokens(tokens) }
  catch (_) {
    try { offline.clearLedgerCaches() } catch (_) {}
    writeTokens(tokens)
  }
  return tokens
}

function wechatLogin() {
  return new Promise((resolve, reject) => wx.login({ success: resolve, fail: reject }))
    .then(({ code }) => rawRequest("/v1/auth/wechat", { method: "POST", data: { code } }))
    .then(storeTokens)
}

function ensureAuthenticated(force = false) {
  if (!force && wx.getStorageSync("access_token")) return Promise.resolve()
  if (authenticationPromise) return authenticationPromise
  const refreshToken = wx.getStorageSync("refresh_token")
  const authenticate = refreshToken
    ? rawRequest("/v1/auth/refresh", { method: "POST", data: { refresh_token: refreshToken } }).then(storeTokens).catch((error) => error.statusCode === 401 ? wechatLogin() : Promise.reject(error))
    : wechatLogin()
  authenticationPromise = authenticate.finally(() => { authenticationPromise = null })
  return authenticationPromise
}

function request(path, options = {}) {
  return rawRequest(path, options).catch((error) => {
    if (error.statusCode !== 401 || options.authRetried || path.startsWith("/v1/auth/")) throw error
    return ensureAuthenticated(true).then(() => rawRequest(path, { ...options, authRetried: true }))
  })
}

function login() { return ensureAuthenticated(true) }

async function createTrip(name, defaultCurrency, clientId, extra = {}) {
  const id=clientId || uuid4()
  try {
    const capabilities=await request('/v1/capabilities')
    if(!capabilities || capabilities.client_trip_id!==true)throw {statusCode:409,message:'服务尚未升级，暂不能创建旅行，请稍后重试'}
    return await request('/v1/trips',{method:'POST',data:{client_id:id,name,default_currency:defaultCurrency,timezone_offset_minutes:new Date().getTimezoneOffset(),...extra}})
  }
  catch(error) {
    if(error && error.code==="NETWORK_ERROR" && !error.statusCode)
      return require('./offline-trips').enqueueTrip(name,defaultCurrency,extra,id)
    throw error
  }
}
function getExchangeRate(date, fromCurrency, toCurrency, tripId) { return request(`/v1/exchange-rates?date=${encodeURIComponent(date)}&from_currency=${encodeURIComponent(fromCurrency)}&to_currency=${encodeURIComponent(toCurrency)}${tripId ? `&trip_id=${encodeURIComponent(tripId)}` : ""}`) }
async function listTrips() {
  const offline=require('./offline-trips')
  await offline.syncPending(module.exports)
  const trips=await request('/v1/trips')
  return offline.rememberTrips(trips)
}
function listTripMembers(tripId) {
  const offline=require('./offline-trips')
  if(offline.isLocalTrip(tripId))return Promise.resolve([{id:offline.account() || 'local-self',is_current:true,is_owner:true,nickname:'我'}])
  return request(`/v1/trips/${tripId}/members`)
}
function createTripInvite(tripId) {
  if(require('./offline-trips').isLocalTrip(tripId))return Promise.reject({message:'旅行同步后即可邀请同行人'})
  return request(`/v1/trips/${tripId}/invites`, { method: "POST" }) }
async function getTripInvite(token) { const invite=await request(`/v1/trip-invites/${encodeURIComponent(token)}`);if(typeof invite.already_member!=='boolean'){const trips=await request('/v1/trips');if(!Array.isArray(trips))throw {message:'暂时无法核对成员状态，请重试'};invite.already_member=trips.some(t=>t.id===(invite.trip_id || invite.id))}return invite }
function acceptTripInvite(token) { return request(`/v1/trip-invites/${encodeURIComponent(token)}/accept`, { method: "POST" }) }
function uuid4() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (token) => {
    const value = Math.floor(Math.random() * 16)
    return (token === "x" ? value : (value & 0x3) | 0x8).toString(16)
  })
}
// Servers from before v3 only name the single version they calculate.
function supportedVersions(capabilities) { return (capabilities && capabilities.supported_calculation_versions) || [capabilities && capabilities.calculation_version] }
// v2 whenever v3 is not confirmed: every server that can save an expense knows it.
async function calculationVersion() {
  try { return supportedVersions(await request('/v1/capabilities')).includes('v3')?'v3':'v2' }
  catch(_) { return 'v2' }
}
async function requireCalculationVersion(payload) {
  const versions=(payload.expenses || []).map(b=>b.calculation_version).filter(v=>v&&v!=='legacy')
  if(!versions.length)return
  let capabilities
  try { capabilities=await request('/v1/capabilities') }
  catch(e) { if(e.statusCode===404 || e.statusCode===405)throw {message:'记账服务需要更新，请保留当前内容，更新后再保存'};throw e }
  if(!versions.every(v=>supportedVersions(capabilities).includes(v)))throw {message:'记账服务需要更新，请保留当前内容，更新后再保存'}
}
async function createExpense(tripId, occurredAt, payload, idempotencyKey) {
  if(require('./offline-trips').isLocalTrip(tripId))return Promise.reject({message:'旅行尚未同步，请恢复网络后再保存消费'})
  await requireCalculationVersion(payload)
  return request(`/v1/trips/${tripId}/expenses`, { method: "POST", data: { occurred_at: occurredAt, payload }, header: { "Idempotency-Key": idempotencyKey || uuid4() } }) }function previewSettlement(tripId, data) { return request(`/v1/trips/${tripId}/settlements/preview`, { method: "POST", data }) }
function listExpenses(tripId) {
  if(require('./offline-trips').isLocalTrip(tripId))return Promise.resolve([])
  return request(`/v1/trips/${tripId}/expenses`)
}
async function updateExpense(tripId, expenseId, revision, occurredAt, payload) { await requireCalculationVersion(payload);return request(`/v1/trips/${tripId}/expenses/${expenseId}`, { method: "PATCH", data: { revision, occurred_at: occurredAt, payload } }) }
function deleteExpense(tripId, expenseId) { return request(`/v1/trips/${tripId}/expenses/${expenseId}`, { method: "DELETE" }) }
async function deleteTrip(tripId) { const result=await request(`/v1/trips/${tripId}`, { method: "DELETE" });require("./offline-trips").forgetTrip(tripId);return result }
function publishSettlement(tripId, data, idempotencyKey) { return request(`/v1/trips/${tripId}/settlements/publish`, { method: "POST", data, header: { "Idempotency-Key": idempotencyKey || uuid4() } }) }
function createShareLink(tripId, expiresInDays) { return request(`/v1/trips/${tripId}/share-links`, { method: "POST", data: { expires_in_days: expiresInDays } }) }
function cloudUpload(cloudPath, filePath) {
  return new Promise((resolve, reject) => wx.cloud.uploadFile({
    cloudPath, filePath,
    success(response) { response.fileID ? resolve(response.fileID) : reject({ code: "NETWORK_ERROR", message: "小票上传未完成" }) },
    fail(error) { console.error("receipt_upload_failed", { errMsg: error.errMsg || "", hasFilePath: Boolean(filePath) }); reject({ code: "NETWORK_ERROR", message: "网络不可用，请稍后重试" }) }
  }))
}

async function uploadReceipt(tripId, filePath, options = {}) {
  await ensureAuthenticated()
  const extension = String(filePath || "").toLowerCase().endsWith(".png") ? "png" : "jpg"
  const fileID = await cloudUpload(`receipt-share/inbox/${uuid4()}.${extension}`, filePath)
  try {
    return await request("/v1/receipt-jobs/file", { method: "POST", data: { trip_id: tripId, file_id: fileID, recognize: options.recognize !== false } })
  } catch (error) {
    if (wx.cloud && wx.cloud.deleteFile) wx.cloud.deleteFile({ fileList: [fileID], fail() {} })
    if (error.statusCode === 401 && !options.authRetried) {
      await ensureAuthenticated(true)
      return uploadReceipt(tripId, filePath, { ...options, authRetried: true })
    }
    throw error
  }
}

function getReceiptJob(jobId) { return request(`/v1/receipt-jobs/${jobId}`) }
function getExpenseReceipt(tripId, expenseId) { return request(`/v1/trips/${encodeURIComponent(tripId)}/expenses/${encodeURIComponent(expenseId)}/receipt`) }
async function downloadExpenseReceipt(tripId, expenseId, onProgress) {
  const metadata = await request(`/v1/trips/${encodeURIComponent(tripId)}/expenses/${encodeURIComponent(expenseId)}/receipt/preview`)
  if (!metadata || !metadata.file_id) {
    throw { statusCode: 404, code: "RECEIPT_IMAGE_MISSING", message: "原图不存在，请重新上传小票" }
  }
  return new Promise((resolve, reject) => {
    const task = wx.cloud.downloadFile({
      fileID: metadata.file_id,
      success(r) {
        if (r.tempFilePath) return resolve(r.tempFilePath)
        reject({ code: "RECEIPT_DOWNLOAD_FAILED", message: "原图暂时无法下载，请稍后重试" })
      },
      fail(e) { reject({ code: "RECEIPT_DOWNLOAD_FAILED", message: String(e.errMsg || "").includes("timeout") ? "原图下载超时，请重试" : "原图下载失败，请检查网络后重试" }) },
    })
    if (onProgress && task && task.onProgressUpdate) task.onProgressUpdate(onProgress)
  })
}
async function getLedger(tripId) {
  const offline=require('./offline-trips')
  if(offline.isLocalTrip(tripId))return {members:[offline.account() || 'local-self'],days:[],payments:[],payer_marks:[],summary:[],expense_summaries:[],offline:true}
  const result=await request(`/v1/trips/${tripId}/ledger`)
  if(result.contract_version!==2)result.compatibilityError="服务尚未更新，待结清状态暂不可用；账单明细仍可查看"
  offline.cacheLedger(tripId,result)
  return result
}
function previewPayment(tripId, dates = null) { return request(`/v1/trips/${tripId}/payments/preview`, { method: 'POST', data: { dates } }) }
function markPayment(tripId, data, idempotencyKey) { return request(`/v1/trips/${tripId}/payments`, { method: 'POST', data, header: { "Idempotency-Key": idempotencyKey || uuid4() } }) }
function revokePayment(tripId, id, idempotencyKey) { return request(`/v1/trips/${tripId}/payments/${id}/revoke`, { method: 'POST', header: { "Idempotency-Key": idempotencyKey || uuid4() } }) }
async function ledgerSummary() { const result=await request('/v1/trips/ledger-summary');if(result.contract_version!==2)result.compatibilityError='服务尚未更新，待结清汇总暂不可用';return result }
function updateTripDates(tripId, data) {
  const offline=require('./offline-trips')
  if(offline.isLocalTrip(tripId))return Promise.resolve(offline.updateDates(tripId,data))
  return request(`/v1/trips/${tripId}`, {method:'PATCH',data})
}
function markPaid(tripId,data,idempotencyKey) { return request(`/v1/trips/${tripId}/payments/mark-paid`,{method:'POST',data,header:{ "Idempotency-Key": idempotencyKey || uuid4() }}) }
function revokePayerMark(tripId,id) { return request(`/v1/trips/${tripId}/payer-marks/${id}/revoke`,{method:'POST'}) }
module.exports = { markPaid, revokePayerMark, getLedger, previewPayment, markPayment, revokePayment, ledgerSummary, updateTripDates }
Object.assign(module.exports, { calculationVersion, request, login, ensureAuthenticated, createTrip, getExchangeRate, listTrips, listTripMembers, createTripInvite, getTripInvite, acceptTripInvite, createExpense, listExpenses, updateExpense, deleteExpense, deleteTrip, previewSettlement, publishSettlement, createShareLink, uploadReceipt, getReceiptJob, getExpenseReceipt, downloadExpenseReceipt })

function updateProfile(nickname){return request('/v1/me',{method:'PATCH',data:{nickname}})}
function updateTripName(tripId,name){
 const offline=require('./offline-trips')
 if(offline.isLocalTrip(tripId))return Promise.resolve(offline.updateDates(tripId,{name}))
 return request(`/v1/trips/${tripId}/name`,{method:'PATCH',data:{name}})
}
Object.assign(module.exports,{updateProfile,updateTripName})

function updateTripNickname(tripId,nickname){return request(`/v1/trips/${tripId}/members/me`,{method:"PATCH",data:{nickname}})}
module.exports.updateTripNickname=updateTripNickname

function setTripTimezone(tripId,offset){return request(`/v1/trips/${tripId}/timezone`,{method:"PATCH",data:{timezone_offset_minutes:offset}})}
module.exports.setTripTimezone=setTripTimezone
// Placeholder members and settlement cadence (stage 6b).
function addPlaceholder(tripId,nickname){return request(`/v1/trips/${tripId}/placeholders`,{method:"POST",data:{nickname}})}
function deletePlaceholder(tripId,placeholderId){return request(`/v1/trips/${tripId}/placeholders/${encodeURIComponent(placeholderId)}`,{method:"DELETE"})}
function claimPlaceholder(token,placeholderId){return request(`/v1/trip-invites/${encodeURIComponent(token)}/claim`,{method:"POST",data:{placeholder_id:placeholderId}})}
function setSettlementCadence(tripId,cadence){return request(`/v1/trips/${tripId}/settlement-cadence`,{method:"PATCH",data:{settlement_cadence:cadence}})}
Object.assign(module.exports,{addPlaceholder,deletePlaceholder,claimPlaceholder,setSettlementCadence})
