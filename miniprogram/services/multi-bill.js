// Day bill for trips of three or more members (Figma 04c–04f).
// Pure functions: the page passes in the ledger, members and the day, and
// renders what comes back. Two-member trips keep their own layout.
const money = require('./money')
const paymentStatus = require('./payment-status')

// Neutral member colors. Brand green stays reserved for 我 and receivable amounts.
const PALETTE = ['#3F4C59', '#5A6570', '#4A5550', '#5C564E', '#4B5563', '#63605A']

// Member id is the user id, so the same person keeps one color on every trip.
function colorForMember(id) {
  const key = String(id || '')
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  return PALETTE[hash % PALETTE.length]
}

function people(members, currentId) {
  const others = (members || []).filter((m) => String(m.id) !== String(currentId))
  const byId = {}
  for (const m of members || []) {
    const id = String(m.id)
    const current = id === String(currentId)
    const nickname = String(m.nickname || '').trim()
    // Cards, lists and avatars show the nickname of this trip. Only a viewer
    // who has none yet reads 「我」.
    const name = current ? nickname || '我' : nickname || '成员' + (others.indexOf(m) + 1)
    byId[id] = {
      id,
      current,
      placeholder: !!m.is_placeholder,
      name,
      nickname: nickname || '同行人',
      // 「你」 is kept for sentences: "小林应还你".
      speak: current ? '你' : name,
      initial: Array.from(name)[0],
      // A longer name is written out under the avatar.
      long: Array.from(name).length > 1,
      color: current ? '#2F5D4E' : colorForMember(id),
    }
  }
  return byId
}

function unknown(id) {
  return { id, name: '已退出的成员', nickname: '已退出的成员', speak: '已退出的成员', initial: '?', color: '#8F8C84', placeholder: false, current: false }
}

function timeLabel(value, now = new Date()) {
  if (!value) return ''
  const d = new Date(value)
  const day = d.toDateString() === now.toDateString() ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function shortDate(value) {
  return String(value).slice(5).replace('-', '/').replace(/^0/, '').replace('/0', '/')
}

function unitLabel(currency) {
  return currency === 'CNY' ? '人民币' : currency
}

function sameTransfer(row, item) {
  return row.currency === item.currency && row.from_participant_id === item.from_participant_id && row.to_participant_id === item.to_participant_id
}

// 12/19, or 12/19–12/20 for a transfer across several days.
function spanText(dates) {
  const days = Array.from(new Set(dates || [])).filter(Boolean).sort()
  if (!days.length) return ''
  return days.length === 1 ? shortDate(days[0]) : `${shortDate(days[0])}–${shortDate(days[days.length - 1])}`
}

// What the transfer card shows on top of the row: whose side the viewer is on,
// the status tag, the line under the avatars and at most two buttons.
function withCard(view, { payments, marks, now }) {
  const { from, to } = view
  const role = view.offset ? 'offset' : from.current ? 'pay' : to.current ? 'receive' : 'other'
  const L = paymentStatus.LABELS
  view.role = role
  view.heading = role === 'pay' ? '你要付' : role === 'receive' ? '你要收' : role === 'offset' ? '互相抵消' : `${from.name} 付给 ${to.name}`
  view.amountTone = role === 'pay' ? 'payable' : role === 'receive' ? 'receivable' : 'plain'
  view.line = spanText(view.dates)
  if (view.status === 'settled') {
    view.badge = { label: view.offset ? '已抵消' : L.settled, tone: 'settled' }
    view.line = view.note
    view.brief = view.badge.label
    if (role === 'pay') view.heading = '你已付'
    if (role === 'receive') view.heading = '你已收'
  } else if (view.status === 'marked') {
    const mark = (marks || []).find((m) => m.id === view.markId) || {}
    const when = timeLabel(mark.marked_at, now)
    view.badge = role === 'receive' ? { label: L.marked, tone: 'receivable' } : role === 'pay' ? { label: view.statusLabel, tone: 'waiting' } : { label: L.other, tone: 'waiting' }
    view.line = role === 'receive' ? `${from.name} 说${when} 已付款` : role === 'pay' ? `${when} 已标记付款` : view.line
    view.brief = `等${to.name}确认`
  } else {
    view.badge = role === 'pay' ? { label: L.payable, tone: 'payable' } : role === 'receive' ? { label: L.receivable, tone: 'receivable' } : { label: L.other, tone: 'waiting' }
    view.brief = role === 'other' ? `等${from.name}付款` : view.badge.label
    if (role === 'offset') view.line = view.subtitle
  }
  view.showNames = !!((from && from.long) || to.long)
  // A transfer that settles nothing by itself has no calculation to open.
  view.detail = !view.offset
  return view
}

// One transfer as the 04d states describe it, seen from the current member.
function transferRow(row, context) {
  return withCard(describeTransfer(row, context), context)
}

function describeTransfer(row, { who, current, payments, marks, now }) {
  const from = row.from_participant_id ? who(row.from_participant_id) : null
  const to = who(row.to_participant_id)
  const mine = (from && from.current) || to.current
  const bothPlaceholders = !!(from && from.placeholder && to.placeholder)
  const days = row.dates || []
  const view = {
    key: [row.status, row.payment_id || row.mark_id || '', row.currency, row.from_participant_id, row.to_participant_id].join(':'),
    status: row.status,
    currency: row.currency,
    amount: row.amount,
    amountText: money.formatMoney(row.currency, row.amount),
    unit: unitLabel(row.currency),
    from,
    to,
    offset: !!row.offset_only || !from,
    mine: !!mine,
    dates: days,
    span: days.length > 1 ? `${shortDate(days[0])}–${shortDate(days[days.length - 1])} 共 ${days.length} 天 · 整笔` : '',
    tone: row.status === 'settled' ? 'settled' : from && from.current ? 'payable' : to.current ? 'receivable' : 'plain',
    actions: [],
    note: '',
    noteTone: 'green',
    raw: row,
  }
  view.title = view.offset ? `${to.name} · 互相抵消` : `${from.name} → ${to.name}`
  if (row.status === 'settled') {
    const payment = (payments || []).find((p) => p.id === row.payment_id) || {}
    const actor = who(payment.created_by || '')
    const when = timeLabel(payment.created_at, now)
    view.subtitle = view.offset ? '已抵消' : from.placeholder || to.placeholder ? '占位成员' : '已结清'
    view.paymentId = row.payment_id
    view.note = payment.on_behalf
      ? `已结清 · ${actor.name} ${when} 代为确认`
      : view.offset
        ? `已结清 · ${actor.name} ${when} 确认抵消`
        : `${actor.current ? '你' : actor.name} ${when} 确认收款`
    view.noteTone = 'muted'
    view.revocable = true
    return view
  }
  if (row.status === 'marked') {
    const mark = (marks || []).find((m) => m.id === row.mark_id) || {}
    const marker = who(mark.marked_by || '')
    view.markId = row.mark_id
    view.markDates = mark.dates || days
    const names = {
      [from && from.id]: from && (from.nickname || from.name),
      [to.id]: to.nickname || to.name,
    }
    const currentId = current || (from && from.current && from.id) || (to.current && to.id) || ''
    const status = paymentStatus.transferStatus({ ...row, status: 'marked', mark }, { currentId, names, now })
    view.statusLabel = status.label
    view.note = status.markedNote
    view.noteTone = 'muted'
    if (to.current) {
      view.subtitle = status.label
      view.actions = [{ kind: 'confirm', label: '确认已收款', primary: true }]
    } else {
      view.subtitle = from && from.current ? status.label : `等${to.name}确认收款`
      if (marker.current) view.revokeMark = true
    }
    return view
  }
  // Pending.
  if (view.offset) {
    view.subtitle = '这几天的账互相抵消，不用转账'
    view.actions = [{ kind: 'offset', label: '确认抵消', primary: true }]
    return view
  }
  if (from.current) {
    view.subtitle = to.placeholder ? `${to.name} 是占位成员 · 确认后直接结清` : paymentStatus.LABELS.payable
    view.statusLabel = paymentStatus.LABELS.payable
    view.actions = [{ kind: 'copy', label: '复制金额' }, { kind: 'paid', label: '我已付款', primary: true }]
  } else if (to.current) {
    view.subtitle = from.placeholder ? '占位成员' : paymentStatus.LABELS.receivable
    view.statusLabel = from.placeholder ? '占位成员' : paymentStatus.LABELS.receivable
    view.actions = from.placeholder
      ? [{ kind: 'receivedFromPlaceholder', label: '标记已收', primary: true }]
      : [{ kind: 'remind', label: '提醒' }, { kind: 'confirm', label: '确认已收款', primary: true }]
  } else if (bothPlaceholders) {
    view.subtitle = '双方都是占位成员 · 任何人可代为结清'
    view.actions = [{ kind: 'settleForPlaceholders', label: '代为结清' }]
  } else {
    view.subtitle = `等${from.name}付款`
  }
  return view
}

// The modal text for actions that settle at once (04e).
function confirmation(view, kind) {
  if (kind === 'paid' && view.to.placeholder) {
    return { title: `确认已付给 ${view.to.name} ${view.amountText}？`, content: `${view.to.name} 是占位成员，不使用小程序。确认后这笔直接结清，之后可以撤销。`, confirmText: '确认已付' }
  }
  if (kind === 'receivedFromPlaceholder') {
    return { title: `确认已收到 ${view.from.name} 的 ${view.amountText}？`, content: `${view.from.name} 是占位成员，不使用小程序。确认后这笔直接结清，之后可以撤销。`, confirmText: '确认已收' }
  }
  if (kind === 'settleForPlaceholders') {
    return { title: `确认 ${view.from.name} 已付给 ${view.to.name} ${view.amountText}？`, content: '两人都是占位成员。确认后这笔直接结清，记录为你代为操作，之后可以撤销。', confirmText: '确认结清' }
  }
  if (kind === 'offset') {
    return { title: '确认互相抵消？', content: `${view.to.name}这几天收的和付的正好相等，不用转账。确认后这几天结清，之后可以撤销。`, confirmText: '确认抵消' }
  }
  if (kind === 'paid') {
    return { title: `已付给 ${view.to.name} ${view.amountText}？`, content: '请确认已经实际转账。标记后等对方确认收款才算结清。', confirmText: '我已付款' }
  }
  // wx.showModal confirmText is limited to 4 characters; 「确认已收款」 is 5 and the modal never opens.
  return { title: `确认已收到 ${view.from.name} 的 ${view.amountText}？`, content: '确认后这笔结清，之后可以撤销。', confirmText: '确认收款' }
}

// Per member: net on the right, paid and owed below (04c), plus a line for
// adjustments rolled in from a settled day (04f).
function splitRows(day, who, order) {
  return (day.groups || []).map((g) => {
    const carries = (day.carry_entries || []).filter((c) => c.currency === g.currency)
    return {
      currency: g.currency,
      unit: g.currency === 'CNY' ? '元' : g.currency,
      members: order.map((id) => {
        const p = who(id)
        const net = (g.net_by_participant[id] || {}).amount || '0'
        const carry = carries.filter((c) => c.participant_id === id)
        const units = money.units(net, g.currency)
        return {
          id,
          name: p.name,
          placeholder: p.placeholder,
          netText: (units > BigInt(0) ? '+' : '') + money.formatMoney(g.currency, net),
          tone: units > BigInt(0) ? 'receivable' : units < BigInt(0) ? 'payable' : 'plain',
          detail: `实付 ${money.formatMoney(g.currency, (g.paid_by_participant[id] || {}).amount || '0')} · 应承担 ${money.formatMoney(g.currency, (g.responsibility_by_participant[id] || {}).amount || '0')}`,
          carry: carry.map((c) => `含 ${shortDate(c.source_date)} 补差 ${money.units(c.signed_amount, c.currency) > BigInt(0) ? '+' : ''}${money.formatMoney(c.currency, c.signed_amount)}`).join('；'),
        }
      }),
    }
  })
}

function expenseRows(records, ledger, who, labels) {
  return records.map((record) => {
    const view = money.expenseView(record, ledger.currency, labels)
    const summary = (ledger.expense_summaries || []).find((x) => x.id === record.id) || {}
    const group = (summary.groups || [])[0]
    const shares = group ? Object.values(group.responsibility_by_participant || {}).map((v) => v.amount).filter((a) => Number(a) > 0) : []
    const even = shares.length > 0 && shares.every((a) => a === shares[0])
    const payer = ((record.payload || {}).expenses || [])[0]?.payer_id
    const by = payer ? who(payer) : null
    return {
      id: record.id,
      title: view.title,
      meta: [shares.length ? `${shares.length} 人${even ? '平分' : '分摊'}` : '', by ? `${by.name} 付` : ''].filter(Boolean).join(' · '),
      originalText: view.originalText,
      settlementText: view.settlementText && view.settlementText !== view.originalText ? view.settlementText.replace(/^(≈\s*)?/, '≈ ') : '',
    }
  })
}

// Everything the multi-member day bill shows.
function dayView({ ledger, members, currentId, date, records, trip, now = new Date() }) {
  const known = people(members, currentId)
  const who = (id) => known[String(id)] || unknown(id)
  const day = (ledger.days || []).find((d) => d.date === date) || null
  const labels = Object.fromEntries(Object.values(known).map((p) => [p.id, p.name]))
  const order = Object.keys(known).sort((a, b) => Number(known[b].current) - Number(known[a].current))
  const rows = ((day && day.transfers) || []).map((row) => transferRow(row, { who, current: currentId, payments: ledger.payments, marks: ledger.payer_marks, now }))
  const settled = rows.filter((r) => r.status === 'settled').length
  const carriedOut = (ledger.days || []).filter((d) => (d.carry_entries || []).some((c) => c.source_date === date)).map((d) => d.date)
  const open = rows.filter((r) => r.status !== 'settled').length
  const status = day ? day.status : 'recording'
  const tag = paymentStatus.dayStatus(day || { status: 'recording', date }, { currentId, names: Object.fromEntries(Object.values(known).map((p) => [p.id, p.current ? '' : p.name])), marks: ledger.payer_marks, trip, now })
  return {
    day,
    status,
    statusLabel: tag.label,
    statusTone: tag.tone,
    rows,
    transferSummary: `共 ${rows.length} 笔 · 已结清 ${settled} 笔`,
    splits: day ? splitRows(day, who, order) : [],
    expenses: expenseRows(records, ledger, who, labels),
    carriedOut: carriedOut.length ? { date: carriedOut[0], text: `之后的改动已转入 ${shortDate(carriedOut[0])} ›` } : null,
    // A member can hold a balance no transfer matches yet; it is settled
    // together with the day it rolls into.
    unmatched: status === 'pending' && !open && (day.balances || []).length > 0,
    footnote: `按每笔消费的参考汇率折算成${unitLabel(ledger.currency) === '人民币' ? '人民币' : ledger.currency}。付款方标记已付款，收款方确认后结清。`,
  }
}

function carryDayLabel(value) {
  const [, month, day] = String(value).split('-')
  return `${Number(month)}月${Number(day)}日`
}

function copyBillText({ tripName, title, fromName, toName, amountText, expenseCount, original, recording, carryDates }) {
  const head = `${tripName} · ${title}`
  const line = `${recording ? '目前 ' : ''}${fromName} 应付 ${toName} ${amountText}`
  const carries = Array.from(new Set((carryDates || []).filter(Boolean))).sort()
  let detail
  if (!expenseCount && carries.length) {
    detail = `（${carries.map(carryDayLabel).join('、')} 补记的消费转到这天结清）`
  } else if (expenseCount && carries.length) {
    const extra = `另含 ${carries.map(carryDayLabel).join('、')} 补差`
    detail = recording
      ? `（${expenseCount} 笔消费，共 ${original}；${extra}；今天的账还在记，金额可能会变）`
      : `（${expenseCount} 笔消费，共 ${original}；${extra}）`
  } else {
    detail = recording
      ? `（${expenseCount} 笔消费，共 ${original}；今天的账还在记，金额可能会变）`
      : `（${expenseCount} 笔消费，共 ${original}）`
  }
  return recording ? `${head}\n${line}\n${detail}` : `${head}\n${line}\n${detail}\n付完请在驴行迹里点「我已付款」`
}

function monthDay(value) {
  const [, month, day] = String(value).split('-')
  return `${Number(month)}月${Number(day)}日`
}

function dateRangeTitle(dates) {
  const days = Array.from(new Set(dates || [])).filter(Boolean).sort()
  if (days.length < 2) return ''
  const start = days[0], end = days[days.length - 1]
  const sameMonth = start.slice(0, 7) === end.slice(0, 7)
  return `${monthDay(start)}–${sameMonth ? `${Number(end.slice(8))}日` : monthDay(end)}`
}

function sumParticipant(ledger, dates, currency, participantId, field) {
  const amounts = []
  for (const day of (ledger && ledger.days) || []) {
    if (dates.length && !dates.includes(day.date)) continue
    for (const group of day.groups || []) {
      if (group.currency !== currency) continue
      amounts.push(((group[field] || {})[participantId] || {}).amount || '0')
    }
  }
  return amounts.length ? money.sum(amounts, currency) : money.normalize('0', currency)
}

function carryNotes(ledger, dates, currency, participantId) {
  const notes = []
  for (const day of (ledger && ledger.days) || []) {
    if (dates.length && !dates.includes(day.date)) continue
    for (const entry of day.carry_entries || []) {
      if (String(entry.participant_id) !== String(participantId) || entry.currency !== currency) continue
      notes.push(`含 ${monthDay(entry.source_date)} 补差 ${money.formatMoney(entry.currency, entry.signed_amount || entry.amount || '0')}`)
    }
  }
  return notes
}

function copyMultiBillText({ tripName, title, dates, fromName, toName, amountText, ledger, payerId, currency, rows, recording }) {
  const scope = Array.from(new Set(dates || [])).filter(Boolean).sort()
  const range = dateRangeTitle(scope)
  const head = `${tripName} · ${range || title}`
  const line = `${recording ? '目前 ' : ''}${fromName} 应付 ${toName} ${amountText}`
  const span = scope.length > 1 ? '这几天' : '当天'
  const owed = money.formatMoney(currency, sumParticipant(ledger, scope, currency, payerId, 'responsibility_by_participant'))
  const paid = money.formatMoney(currency, sumParticipant(ledger, scope, currency, payerId, 'paid_by_participant'))
  const outgoing = (rows || []).filter((row) => row.from && String(row.from.id) === String(payerId) && row.currency === currency && row.status !== 'settled')
  const parts = [`${fromName}${span}应承担 ${owed}，自己已付 ${paid}`]
  if (outgoing.length > 1) {
    const total = money.formatMoney(currency, money.sum(outgoing.map((row) => row.amount), currency))
    parts.push(`共需付 ${total}，分 ${outgoing.length} 笔，这是付给${toName}的一笔`)
  }
  if (recording) parts.push('今天的账还在记，金额可能会变')
  parts.push(...carryNotes(ledger, scope, currency, payerId))
  const detail = `（${parts.join('，')}）`.replace('，今天的账还在记', '；今天的账还在记')
  return recording ? `${head}\n${line}\n${detail}` : `${head}\n${line}\n${detail}\n付完请在驴行迹里点「我已付款」`
}

module.exports = { expenseRows, spanText, timeLabel, shortDate, unknown, people, colorForMember, transferRow, confirmation, splitRows, dayView, copyBillText, copyMultiBillText, dateRangeTitle, sameTransfer, PALETTE }
