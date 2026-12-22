// Viewer-facing settlement status, shared by the day bill, trip day cards,
// the accounts tab and home. Copy follows who is looking, not the payee.
const money = require('./money')
function timeLabel(value, now = new Date()) {
  if (!value) return ''
  const d = new Date(value)
  const day = d.toDateString() === now.toDateString() ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function nameOf(id, names, fallback = '同行人') {
  if (id == null || id === '') return fallback
  const value = names && (names[id] || names[String(id)])
  const text = String(value || '').trim()
  return !text || text === '我' ? fallback : text
}

function isMarked(transfer) {
  return transfer.status === 'marked' || !!transfer.marked || !!(transfer.mark && transfer.mark.id)
}

function isSettled(transfer) {
  return transfer.status === 'settled' || !!transfer.settled
}

function markedAt(transfer) {
  return (transfer.mark && transfer.mark.marked_at) || transfer.marked_at || transfer.markedAt || ''
}

function markId(transfer) {
  return transfer.mark_id || (transfer.mark && transfer.mark.id) || transfer.markId || ''
}

// One transfer as the current member should read it.
function transferStatus(transfer, { currentId, names = {}, now = new Date() } = {}) {
  const from = String(transfer.from_participant_id || '')
  const to = String(transfer.to_participant_id || '')
  const me = String(currentId || '')
  const fromName = nameOf(from, names)
  const toName = nameOf(to, names)
  if (isSettled(transfer)) {
    return { key: 'settled', label: '已结清', tone: 'settled', markedNote: '', canRevokeMark: false, markId: '' }
  }
  if (isMarked(transfer)) {
    const when = timeLabel(markedAt(transfer), now)
    const payerNote = `${when} 已标记付款`.trim()
    const payeeNote = `${fromName} 说已在${when} 付款，收到后请确认`
    const otherNote = `${fromName} 说已在${when} 付款，等${toName}确认`
    if (from === me) {
      return { key: 'waiting', label: `等${toName}确认`, tone: 'waiting', markedNote: payerNote, canRevokeMark: true, markId: markId(transfer) }
    }
    if (to === me) {
      return { key: 'marked', label: `${fromName}已标记付款`, tone: 'marked', markedNote: payeeNote, canRevokeMark: false, markId: markId(transfer) }
    }
    return { key: 'other-marked', label: `${fromName}已标记付款`, tone: 'waiting', markedNote: otherNote, canRevokeMark: false, markId: markId(transfer) }
  }
  if (from === me) return { key: 'payable', label: '待付款', tone: 'pending', markedNote: '', canRevokeMark: false, markId: '' }
  if (to === me) return { key: 'receivable', label: '待对方付款', tone: 'pending', markedNote: '', canRevokeMark: false, markId: '' }
  return { key: 'other', label: '待结清', tone: 'plain', markedNote: '', canRevokeMark: false, markId: '' }
}

const RANK = { payable: 0, marked: 1, waiting: 2, receivable: 3, 'other-marked': 4, other: 5, settled: 6 }

function amountUnits(amount, currency) {
  try { return money.units(amount == null ? '0' : amount, currency || 'CNY') }
  catch (_) { return null }
}

function sameAmount(left, right, currency) {
  const a = amountUnits(left, currency), b = amountUnits(right, currency)
  return a != null && b != null && a === b
}

function mineOpen(transfers, currentId) {
  const me = String(currentId || '')
  return (transfers || []).filter((t) => {
    if (!t || t.offset_only || t.direction === 'offset' || !t.from_participant_id) return false
    if (isSettled(t)) return false
    const units = amountUnits(t.amount, t.currency)
    if (units === BigInt(0)) return false
    return String(t.from_participant_id) === me || String(t.to_participant_id) === me
  })
}

// When several of my transfers are open, show the one that still needs me first.
function aggregateStatus(transfers, opts = {}) {
  const rows = mineOpen(transfers, opts.currentId).map((t) => transferStatus(t, opts))
  if (!rows.length) return { key: 'none', label: '', tone: 'plain', markedNote: '', canRevokeMark: false, markId: '' }
  return rows.slice().sort((a, b) => (RANK[a.key] ?? 9) - (RANK[b.key] ?? 9))[0]
}

function dayStatusLabel(day, opts = {}) {
  if (!day) return ''
  if (day.status === 'recording') return '记录中'
  if (day.status === 'invalid') return '需补全'
  if (day.status === 'settled') return '已结清'
  const transfers = (day.transfers && day.transfers.length ? day.transfers : day.pending) || []
  const withMarks = transfers.map((t) => preferBackendStatus(t, opts.marks, opts.dates || (day.date ? [day.date] : [])))
  const status = aggregateStatus(withMarks, opts)
  if (status.label) return status.label
  return day.status === 'pending' ? '待结清' : ''
}

function attachMark(transfer, marks, dates) {
  if (isMarked(transfer) || isSettled(transfer) || !marks || !marks.length) return transfer
  const scope = dates && dates.length ? dates : transfer.dates || []
  const mark = marks.find((m) => !m.revoked_at && !m.confirmed_payment_id && !m.stale
    && m.currency === transfer.currency
    && String(m.from_participant_id) === String(transfer.from_participant_id)
    && String(m.to_participant_id) === String(transfer.to_participant_id)
    && sameAmount(m.amount, transfer.amount, transfer.currency || m.currency)
    && (!scope.length || ((m.dates || []).length === scope.length && scope.every((d) => (m.dates || []).includes(d)))))
  return mark ? { ...transfer, status: 'marked', marked: true, mark, mark_id: mark.id, marked_at: mark.marked_at } : transfer
}

// Backend annotate_transfers already stamps pending/marked/settled on each day.
// Rematch marks only when that status is missing, such as an offline cache.
function preferBackendStatus(transfer, marks, dates) {
  if (transfer && (transfer.status === 'pending' || transfer.status === 'marked' || transfer.status === 'settled')) return transfer
  return attachMark(transfer, marks, dates)
}

function namesFromMembers(members) {
  return Object.fromEntries((members || []).map((m) => [String(m.id), String(m.nickname || '').trim() || '同行人']))
}

function currentMemberId(members) {
  return ((members || []).find((m) => m.is_current) || {}).id || ''
}

module.exports = {
  timeLabel,
  transferStatus,
  aggregateStatus,
  dayStatusLabel,
  attachMark,
  preferBackendStatus,
  namesFromMembers,
  currentMemberId,
  mineOpen,
}
