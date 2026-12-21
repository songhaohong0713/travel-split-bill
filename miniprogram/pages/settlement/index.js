const { publishSettlement, listTripMembers } = require("../../services/api")
const { memberLabelMap } = require("../../services/member-labels")

function readJson(value, fallback) {
  try { return value ? JSON.parse(decodeURIComponent(value)) : fallback } catch (_) { return fallback }
}

function currencyGroups(result) {
  if (result && Array.isArray(result.groups)) return result.groups
  const transfers = result && result.transfers || []
  const currency = transfers[0] && transfers[0].amount && transfers[0].amount.currency || "CNY"
  return [{ currency, transfers }]
}

function displayGroups(result, labels = {}) {
  return currencyGroups(result).map((group) => ({ ...group, transfers: (group.transfers || []).map((transfer) => ({
    ...transfer,
    fromName: labels[transfer.from_participant_id] || "同行人",
    toName: labels[transfer.to_participant_id] || "同行人",
  })) }))
}

Page({
  data: { transfers: [], currencyGroups: [], tripId: "", previewPayload: null, published: false, publishing: false },
  onLoad(query) {
    const result = readJson(query.result, {})
    const previewPayload = readJson(query.preview, null)
    const tripId = query.tripId || ""
    this.setData({ tripId, previewPayload, transfers: result.transfers || [], currencyGroups: displayGroups(result) })
    return listTripMembers(tripId).then((members) => this.setData({ currencyGroups: displayGroups(result, memberLabelMap(members)) })).catch(() => {})
  },
  publish() {
    const { tripId, previewPayload, publishing } = this.data
    if (publishing) return
    if (!tripId || !previewPayload) return wx.showToast({ title: "缺少结算数据，请返回重新预览", icon: "none" })
    this.setData({ publishing: true })
    this.publishKey = this.publishKey || "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const n = Math.floor(Math.random() * 16); return (c === "x" ? n : (n & 0x3) | 0x8).toString(16) })
    publishSettlement(tripId, previewPayload, this.publishKey)
      .then((published) => {
        this.publishKey = null
        return listTripMembers(tripId).catch(() => []).then((members) => {
          this.setData({ published: true, transfers: published.result.transfers || this.data.transfers, currencyGroups: displayGroups(published.result, memberLabelMap(members)) })
          wx.showToast({ title: "结算版本已发布", icon: "success" })
        })
      })
      .catch((e) => {
        if (!e || e.code !== "NETWORK_ERROR") this.publishKey = null
        wx.showToast({ title: e.message || "发布失败", icon: "none" })
      })
      .finally(() => this.setData({ publishing: false }))
  }
})

if (typeof module !== "undefined") module.exports = { currencyGroups, displayGroups }
