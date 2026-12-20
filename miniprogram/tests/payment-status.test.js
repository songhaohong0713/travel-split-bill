const test = require('node:test')
const assert = require('node:assert/strict')
const status = require('../services/payment-status')

const names = { me: '鸡', other: '驴' }
const now = new Date('2026-12-20T15:00:00')

test('unmarked, marked and settled labels follow the viewer', () => {
  const pending = { currency: 'CNY', amount: '10.00', from_participant_id: 'me', to_participant_id: 'other', status: 'pending' }
  assert.equal(status.transferStatus(pending, { currentId: 'me', names }).label, '待付款')
  assert.equal(status.transferStatus(pending, { currentId: 'other', names }).label, '待对方付款')

  const marked = { ...pending, status: 'marked', mark: { id: 'm1', marked_at: '2026-12-20T14:20:00', marked_by: 'me' } }
  assert.equal(status.transferStatus(marked, { currentId: 'me', names, now }).label, '等驴确认')
  assert.equal(status.transferStatus(marked, { currentId: 'me', names, now }).markedNote, '今天 14:20 已标记付款')
  assert.equal(status.transferStatus(marked, { currentId: 'other', names, now }).label, '鸡已标记付款')
  assert.equal(status.transferStatus(marked, { currentId: 'other', names, now }).markedNote, '鸡 说已在今天 14:20 付款，收到后请确认')

  const settled = { ...pending, status: 'settled' }
  assert.equal(status.transferStatus(settled, { currentId: 'me', names }).label, '已结清')
  assert.equal(status.transferStatus(settled, { currentId: 'other', names }).label, '已结清')
})

test('day cards prefer the viewer transfer that still needs action', () => {
  const day = {
    date: '2026-12-19',
    status: 'pending',
    transfers: [
      { currency: 'CNY', amount: '10.00', from_participant_id: 'me', to_participant_id: 'other', status: 'marked', mark_id: 'm1' },
    ],
  }
  const marks = [{ id: 'm1', currency: 'CNY', amount: '10.00', from_participant_id: 'me', to_participant_id: 'other', dates: ['2026-12-19'], marked_at: '2026-12-20T14:20:00', marked_by: 'me' }]
  assert.equal(status.dayStatusLabel(day, { currentId: 'me', names, marks, now }), '等驴确认')
  assert.equal(status.dayStatusLabel(day, { currentId: 'other', names, marks, now }), '鸡已标记付款')
})

test('backend day status wins over a leftover local mark match', () => {
  const day = {
    date: '2026-12-19',
    status: 'pending',
    transfers: [
      { currency: 'CNY', amount: '10.00', from_participant_id: 'me', to_participant_id: 'other', status: 'pending' },
    ],
  }
  const marks = [{ id: 'm1', currency: 'CNY', amount: '10.00', from_participant_id: 'me', to_participant_id: 'other', dates: ['2026-12-19'], marked_at: '2026-12-20T14:20:00', marked_by: 'me' }]
  assert.equal(status.dayStatusLabel(day, { currentId: 'me', names, marks, now }), '待付款')
})
