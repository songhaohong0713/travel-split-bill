// Acting on one transfer, shared by the day bill and the payments tab.
// The proposal is always read again first: its token guards against a bill
// that changed meanwhile, and the action goes to the same pair and amount.
const multiBill = require('./multi-bill')

function newKey() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const n = Math.floor(Math.random() * 16)
    return (c === 'x' ? n : (n & 0x3) | 0x8).toString(16)
  })
}

async function send(api, tripId, kind, payload, key) {
  try {
    return kind === 'paid' ? await api.markPaid(tripId, payload, key) : await api.markPayment(tripId, payload, key)
  } catch (error) {
    if (error && error.code === 'NETWORK_ERROR') error.attempt = { kind, payload, key }
    throw error
  }
}

async function perform({ api, tripId, view, kind, dates = null, attempt = null }) {
  if (attempt) return send(api, tripId, attempt.kind || kind, attempt.payload, attempt.key)
  const withMark = kind === 'confirm' && view.markId
  const p = await api.previewPayment(tripId, withMark ? view.markDates : dates)
  const transfers = p.transfers || p.groups || []
  const fresh = transfers.find((t) => view.offset
    ? t.offset_only && t.to_participant_id === view.to.id
    : multiBill.sameTransfer(t, { currency: view.currency, from_participant_id: view.from.id, to_participant_id: view.to.id }) && t.amount === view.amount)
  if (!fresh) throw { message: '账单刚有变化，请刷新后再操作' }
  const payload = { dates: p.dates, token: p.token, currency: view.currency }
  if (view.offset) payload.offset_participant_id = view.to.id
  else {
    Object.assign(payload, { from_participant_id: view.from.id, to_participant_id: view.to.id })
    if (withMark) payload.mark_id = view.markId
    else if (fresh.plan_id) payload.plan_id = fresh.plan_id
  }
  return send(api, tripId, kind, payload, newKey())
}

function ask(view, kind) {
  const text = multiBill.confirmation(view, kind)
  // User cancel resolves false. A modal that never opens (fail) must reject so
  // callers can show an error instead of treating it as cancel.
  return new Promise((resolve, reject) => wx.showModal({
    title: text.title,
    content: text.content,
    confirmText: text.confirmText,
    success: (r) => resolve(!!r.confirm),
    fail: () => reject({ message: '确认框无法打开，请重试' }),
  }))
}

module.exports = { perform, ask, newKey }
