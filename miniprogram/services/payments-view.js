// The payments tab (Figma 07): every transfer the current user pays or
// receives, across trips, grouped by what they have to do next.
const money = require('./money')
const multiBill = require('./multi-bill')
const paymentStatus = require('./payment-status')

function shortDate(value) {
  const [, m, d] = String(value).split('-')
  return `${Number(m)}/${Number(d)}`
}

function range(dates) {
  const days = (dates || []).slice().sort()
  if (!days.length) return ''
  return days.length === 1 ? shortDate(days[0]) : `${shortDate(days[0])}–${shortDate(days[days.length - 1])} 共 ${days.length} 天`
}

function timeLabel(value, now = new Date()) {
  if (!value) return ''
  const d = new Date(value)
  const day = d.toDateString() === now.toDateString() ? '今天' : `${d.getMonth() + 1}/${d.getDate()}`
  return `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function isListedTransfer(t) {
  return t && t.direction !== 'offset' && t.from_participant_id
}

// What needs the user: every row in 「等你确认收款」 and 「你要付」.
// A payment the payer already marked still sits in 「你要付」 until the payee
// confirms, so it counts here too. This is the number on the tab.
function actionCount(summary) {
  let count = 0
  for (const trip of (summary && summary.trips) || []) {
    for (const t of trip.pending || []) {
      if (!isListedTransfer(t)) continue
      if (t.direction === 'receivable' && t.status === 'marked') count += 1
      if (t.direction === 'payable') count += 1
    }
  }
  return count
}

function totals(rows, currencyOrder) {
  const byCurrency = {}
  for (const r of rows) (byCurrency[r.currency] ||= []).push(r.amount)
  const currencies = Object.keys(byCurrency).sort((a, b) => (currencyOrder.indexOf(a) + 1 || 99) - (currencyOrder.indexOf(b) + 1 || 99))
  return {
    text: currencies.length ? currencies.map((c) => money.formatMoney(c, money.sum(byCurrency[c], c))).join(' / ') : money.formatMoney('CNY', '0'),
    note: `${rows.length} 笔 · ${new Set(rows.map((r) => r.tripId)).size} 段旅行`,
  }
}

function build({ summary, trips, membersByTrip, now = new Date() }) {
  const tripNames = Object.fromEntries((trips || []).map((t) => [t.id, t.name]))
  const toConfirm = [], toPay = [], waiting = []
  for (const trip of (summary && summary.trips) || []) {
    const members = membersByTrip[trip.id] || []
    const currentId = (members.find((m) => m.is_current) || {}).id
    const who = multiBill.people(members, currentId)
    const person = (id) => who[String(id)] || { id, name: '成员', speak: '成员', initial: '?', color: '#8F8C84', placeholder: false }
    for (const t of trip.pending || []) {
      if (t.direction === 'offset' || !t.from_participant_id) continue
      const from = person(t.from_participant_id), to = person(t.to_participant_id)
      const other = t.direction === 'receivable' ? from : to
      const row = {
        key: [trip.id, t.currency, t.from_participant_id, t.to_participant_id, t.plan_id || ''].join(':'),
        tripId: trip.id,
        tripName: tripNames[trip.id] || '旅行',
        currency: t.currency,
        amount: t.amount,
        amountText: money.formatMoney(t.currency, t.amount),
        // Nicknames on both sides; a viewer without one reads 「我」.
        title: `${from.name} → ${to.name}`,
        other,
        place: `${tripNames[trip.id] || '旅行'} · ${range(t.dates)}`,
        // The shape the shared actions expect.
        view: { currency: t.currency, amount: t.amount, amountText: money.formatMoney(t.currency, t.amount), from, to, offset: false, markId: t.mark && t.mark.id, markDates: t.mark && t.mark.dates },
        note: '',
        actions: [],
        statusLabel: '',
        revokeMark: false,
        markId: t.mark && t.mark.id,
      }
      const memberNames = Object.fromEntries(Object.values(who).map((p) => [p.id, p.current ? (members.find((m) => String(m.id) === p.id) || {}).nickname || '同行人' : p.name]))
      const status = paymentStatus.transferStatus(t, { currentId, names: memberNames, now })
      row.statusLabel = status.label
      if (t.status === 'marked') {
        row.note = status.markedNote
        row.revokeMark = status.canRevokeMark
      }
      if (t.direction === 'receivable' && t.status === 'marked') {
        row.actions = [{ kind: 'confirm', label: '确认已收款', primary: true }]
        toConfirm.push(row)
      } else if (t.direction === 'payable') {
        if (t.status !== 'marked') row.actions = [{ kind: 'copy', label: '复制金额' }, { kind: 'paid', label: '我已付款', primary: true }]
        if (to.placeholder && t.status !== 'marked') row.place = `${row.place} · ${to.name} 是占位成员，确认后直接结清`
        toPay.push(row)
      } else {
        row.place = from.placeholder ? '占位成员 · 可代为标记' : row.place
        row.actions = [from.placeholder ? { kind: 'receivedFromPlaceholder', label: '标记已收' } : { kind: 'remind', label: '提醒' }]
        waiting.push(row)
      }
    }
  }
  const order = ['CNY']
  const receivable = totals([...toConfirm, ...waiting], order)
  const payable = totals(toPay, order)
  // Keep the subtitle on the same rows the two action groups show.
  const count = toConfirm.length + toPay.length
  return {
    receivable,
    payable,
    groups: [
      { key: 'confirm', title: `等你确认收款 · ${toConfirm.length}`, rows: toConfirm, compact: false },
      { key: 'pay', title: `你要付 · ${toPay.length}`, rows: toPay, compact: false },
      { key: 'wait', title: `等对方付款 · ${waiting.length}`, rows: waiting, compact: true },
    ].filter((g) => g.rows.length),
    count,
    subtitle: count ? `所有旅行汇总 · ${count} 件事等你处理` : '所有旅行汇总 · 没有要处理的事',
  }
}

// The number on the 账款 tab; harmless where tabs are not shown.
function showBadge(count) {
  if (typeof wx === 'undefined' || !wx.setTabBarBadge) return
  if (count > 0) wx.setTabBarBadge({ index: 1, text: String(count > 99 ? '99+' : count), fail() {} })
  else wx.removeTabBarBadge({ index: 1, fail() {} })
}

module.exports = { build, actionCount, range, showBadge }
