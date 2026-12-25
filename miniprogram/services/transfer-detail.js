// Transfer detail: which transfer the page was opened for, and how its amount
// comes out of each day's bill. Pure functions over the ledger; the amount is
// never taken from the page that linked here.
const money = require('./money')
const multiBill = require('./multi-bill')

const ZERO = BigInt(0)

function sortedDates(dates) {
  return Array.from(new Set(dates || [])).filter(Boolean).sort()
}

function sameDates(a, b) {
  const left = sortedDates(a), right = sortedDates(b)
  return left.length === right.length && left.every((d, i) => d === right[i])
}

function monthDay(value) {
  const [, month, day] = String(value).split('-')
  return `${Number(month)}月${Number(day)}日`
}

// The ledger's own row for this pair. Trips of three or more members carry
// every transfer on the days it touches.
function find(ledger, { dates, from, to, currency }) {
  const asked = sortedDates(dates)
  const seen = new Set(), rows = []
  for (const day of (ledger && ledger.days) || []) {
    if (asked.length && !asked.includes(day.date)) continue
    for (const row of day.transfers || []) {
      if (row.currency !== currency || String(row.from_participant_id) !== String(from) || String(row.to_participant_id) !== String(to)) continue
      const key = [row.status, row.payment_id || row.mark_id || '', sortedDates(row.dates).join(',')].join(':')
      if (!seen.has(key)) { seen.add(key); rows.push(row) }
    }
  }
  const open = (row) => row.status !== 'settled'
  return rows.find((row) => open(row) && sameDates(row.dates, asked)) || rows.find(open) || rows.find((row) => sameDates(row.dates, asked)) || rows[0] || null
}

function abs(value) {
  return value < ZERO ? -value : value
}

function signed(units, currency) {
  return (units > ZERO ? '+' : units < ZERO ? '−' : '') + money.formatMoney(currency, money.fromUnits(abs(units), currency))
}

// 「怎么算的」: one line per day for the member the page speaks about (the
// viewer when the transfer is theirs, otherwise the payer), then the total.
// The total is compared with the transfer and never made to match it.
function explain({ ledger, row, who, currentId }) {
  const currency = row.currency
  const from = who(row.from_participant_id), to = who(row.to_participant_id)
  const me = String(currentId || '')
  const subject = from.id === me ? from : to.id === me ? to : from
  const mine = subject.id === me
  const name = mine ? '你' : subject.name
  const settled = row.status === 'settled'
  const first = ((ledger.members || []).slice().sort())[0]
  const format = (units) => money.formatMoney(currency, money.fromUnits(abs(units), currency))
  let total = ZERO
  const lines = []
  for (const date of sortedDates(row.dates).reverse()) {
    const day = ((ledger && ledger.days) || []).find((d) => d.date === date)
    if (!day) continue
    const group = (day.groups || []).find((g) => g.currency === currency)
    const amountOf = (field) => group ? ((group[field] || {})[subject.id] || {}).amount || '0' : '0'
    const net = group ? money.units(amountOf('net_by_participant'), currency) : ZERO
    // Two-member trips record a carry once, from the first member's side.
    const carries = (day.carry_entries || []).filter((c) => c.currency === currency && (c.participant_id ? String(c.participant_id) === subject.id : true)).map((c) => {
      const units = money.units(c.signed_amount, currency)
      return { date: c.source_date, units: c.participant_id || subject.id === String(first) ? units : -units }
    })
    const carried = carries.reduce((sum, c) => sum + c.units, ZERO)
    const balance = (day.balances || []).find((b) => b.currency === currency && String(b.participant_id) === subject.id)
    // What is still open on this day. A settled transfer has nothing open,
    // so it shows the day's own figures.
    const value = settled ? net + carried : balance ? money.units(balance.amount, currency) : ZERO
    if (!group && !carries.length && value === ZERO) continue
    total += value
    const notes = carries.map((c) => `含 ${monthDay(c.date)} 结清后的补差 ${signed(c.units, currency)}`)
    if (!settled && value !== net + carried) notes.push('这一天有一部分已经结清，这里是还没结清的部分')
    lines.push({
      date,
      title: monthDay(date),
      tone: value < ZERO ? 'payable' : value > ZERO ? 'receivable' : 'plain',
      amountText: value < ZERO ? `要付 ${format(value)}` : value > ZERO ? `要收 ${format(value)}` : '不用转账',
      detail: group ? `${name}应承担 ${money.formatMoney(currency, amountOf('responsibility_by_participant'))}，自己已付 ${money.formatMoney(currency, amountOf('paid_by_participant'))}` : '',
      notes,
    })
  }
  const amount = money.units(row.amount, currency)
  const pays = subject.id === from.id
  const span = sortedDates(row.dates).length > 1 ? '这几天' : '这一天'
  const out = { lines, subject: name, totalLabel: '', totalText: '', totalTone: pays ? 'payable' : 'receivable', sentence: '' }
  if (settled) {
    out.totalLabel = '结清时的金额'
    out.totalText = money.formatMoney(currency, row.amount)
    out.totalTone = 'plain'
  } else if (total === (pays ? -amount : amount)) {
    out.totalLabel = `${mine ? '' : subject.name}合计${pays ? '要付' : '要收'}`
    out.totalText = money.formatMoney(currency, row.amount)
  } else if (pays ? total < ZERO : total > ZERO) {
    out.sentence = pays
      ? `${name}${span}一共要付 ${format(total)}，其中 ${money.formatMoney(currency, row.amount)} 付给${to.id === me ? '你' : to.name}`
      : `${name}${span}一共要收 ${format(total)}，其中 ${money.formatMoney(currency, row.amount)} 由${from.id === me ? '你' : from.name}付`
  } else {
    out.sentence = `这笔 ${money.formatMoney(currency, row.amount)} 是几个人${span}的账一起算出来的`
  }
  return out
}

// "12/19、12/20 两天合并成一笔"; more than three days are given as a range.
function mergedNote(dates) {
  const days = sortedDates(dates)
  if (days.length < 2) return ''
  const short = days.map(multiBill.shortDate)
  return days.length > 3 ? `${short[0]}–${short[days.length - 1]} 共 ${days.length} 天合并成一笔` : `${short.join('、')} ${days.length === 2 ? '两' : days.length + ' '}天合并成一笔`
}

module.exports = { find, explain, mergedNote, sortedDates, sameDates }
