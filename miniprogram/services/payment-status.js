// Viewer-facing settlement status, shared by the day bill, trip day cards,
// the accounts tab and home. Copy follows who is looking, not the payee.
const money = require('./money')
function timeLabel(value, now = new Date()) {
  if (!value) return ''
  const d = new Date(value)
  const day = d.toDateString() === now.toDateString() ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// The one place for status words. Tones: payable is amber, receivable is green,
// waiting, recording and settled are grey.
const LABELS = { payable: '待付款', receivable: '待收款', marked: '待确认收款', other: '待结清', settled: '已结清', invalid: '需补全' }

function localToday(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

// A trip settled as a whole holds every day until its last day has passed.
function waitsForTripEnd(trip, today) {
  return !!(trip && trip.settlement_cadence === 'trip' && trip.end_date && today <= trip.end_date)
}

// When a day that cannot be settled yet opens: the day after it.
// `tomorrow` is true when that is the day after today.
function settleDay(date, { today, trip } = {}) {
  const now = today || localToday()
  if (waitsForTripEnd(trip, now)) return { afterTrip: true, tomorrow: false, date: '' }
  if (!date || date <= now) return { afterTrip: false, tomorrow: true, date: '' }
  const next = new Date(date + 'T12:00:00')
  next.setDate(next.getDate() + 1)
  return { afterTrip: false, tomorrow: false, date: localToday(next) }
}

function settleDayText(when) {
  if (when.afterTrip) return '旅行后'
  if (when.tomorrow) return '明天'
  const [, month, day] = when.date.split('-')
  return `${Number(month)}月${Number(day)}日`
}

// The tag of a day that is still open: 「明天可结清」「1月2日可结清」「旅行后结清」.
function recordingLabel(date, opts = {}) {
  const when = settleDay(date, opts)
  return when.afterTrip ? '旅行后结清' : settleDayText(when) + '可结清'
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
    return { key: 'settled', label: LABELS.settled, tone: 'settled', markedNote: '', canRevokeMark: false, markId: '' }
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
      return { key: 'marked', label: LABELS.marked, tone: 'receivable', markedNote: payeeNote, canRevokeMark: false, markId: markId(transfer) }
    }
    return { key: 'other-marked', label: LABELS.other, tone: 'waiting', markedNote: otherNote, canRevokeMark: false, markId: markId(transfer) }
  }
  if (from === me) return { key: 'payable', label: LABELS.payable, tone: 'payable', markedNote: '', canRevokeMark: false, markId: '' }
  if (to === me) return { key: 'receivable', label: LABELS.receivable, tone: 'receivable', markedNote: '', canRevokeMark: false, markId: '' }
  return { key: 'other', label: LABELS.other, tone: 'waiting', markedNote: '', canRevokeMark: false, markId: '' }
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

// The tag of one day, by what the viewer owes or is owed for that day alone.
// A transfer across several days can point the other way; it only adds that a
// payment was already marked.
function dayStatus(day, opts = {}) {
  if (!day) return { label: '', tone: '' }
  if (day.status === 'recording') return { label: recordingLabel(day.date, opts), tone: 'recording' }
  if (day.status === 'invalid') return { label: LABELS.invalid, tone: 'invalid' }
  if (day.status === 'settled') return { label: LABELS.settled, tone: 'settled' }
  const dates = opts.dates || (day.date ? [day.date] : [])
  const stamped = (list) => (list || []).map((t) => preferBackendStatus(t, opts.marks, dates))
  const across = stamped(day.transfers)
  const own = aggregateStatus(stamped(day.pending && day.pending.length ? day.pending : day.transfers), opts)
  if (!own.label) return day.status === 'pending' ? { label: LABELS.other, tone: 'waiting' } : { label: '', tone: '' }
  if (own.key === 'payable' || own.key === 'receivable') {
    const me = String(opts.currentId || '')
    const side = own.key === 'payable' ? 'from_participant_id' : 'to_participant_id'
    const marked = aggregateStatus(across.filter((t) => isMarked(t) && String(t[side] || '') === me), opts)
    if (marked.label) return { label: marked.label, tone: marked.tone }
  }
  return { label: own.label, tone: own.tone }
}

function dayStatusLabel(day, opts = {}) {
  return dayStatus(day, opts).label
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
  dayStatus,
  settleDay,
  settleDayText,
  recordingLabel,
  waitsForTripEnd,
  LABELS,
  attachMark,
  preferBackendStatus,
  namesFromMembers,
  currentMemberId,
  mineOpen,
}
