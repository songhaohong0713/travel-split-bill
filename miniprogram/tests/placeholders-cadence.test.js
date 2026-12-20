// Stage 6b: placeholder members (add, delete, claim) and settlement cadence.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
const plain = (x) => JSON.parse(JSON.stringify(x))

function loadApi(calls, reply = {}) {
  const module = { exports: {} }
  vm.runInNewContext(read('services/api.js'), {
    getApp() { return { globalData: { cloudEnvId: 'test-env', cloudService: 'travel-split-api' } } },
    wx: { getStorageSync() { return 'token' }, cloud: { callContainer(o) { calls.push(o); o.success({ statusCode: 200, data: { data: typeof reply === 'function' ? reply(o) : reply } }) } } },
    require() { return { isLocalTrip: () => false } },
    module, exports: module.exports, Promise, Date,
  })
  return module.exports
}

function modal(answers) {
  const shown = []
  return { shown, showModal(o) { shown.push(o); o.success({ confirm: answers.length ? answers.shift() : true }) } }
}

function detailPage(api, wx = {}) {
  let definition
  const m = { exports: {} }
  vm.runInNewContext(read('services/ledger-view.js'), { module: m, wx, Date, Promise, require(n) { return require('../services/' + n) } })
  vm.runInNewContext(read('pages/trip-detail/index.js'), {
    Page(d) { definition = d },
    require(n) { return n.includes('ledger-view') ? m.exports : n.includes('member-labels') ? require('../services/member-labels') : n.includes('payment-status') ? require('../services/payment-status') : n.includes('money') ? require('../services/money') : n.includes('offline-trips') ? { cacheLedger() {}, isLocalTrip() { return false } } : api },
    wx: { showToast() {}, ...wx }, Date, Promise,
  })
  return { ...definition, data: plain(definition.data), setData(c) { Object.assign(this.data, c) } }
}

function tripApi(overrides = {}) {
  const calls = []
  const members = [
    { id: 'a', is_current: true, is_owner: false, nickname: '我' },
    { id: 'b', is_current: false, is_owner: true, nickname: '小林' },
    { id: 'p', is_current: false, is_placeholder: true, nickname: '阿周' },
  ]
  return {
    calls,
    members,
    listTrips: async () => [{ id: 't', name: '札幌', default_currency: 'CNY', is_owner: false, member_count: members.length, start_date: '2026-11-13', end_date: '2026-11-16', settlement_cadence: 'daily' }],
    listTripMembers: async () => members,
    listExpenses: async () => [],
    getLedger: async () => ({ members: members.map((m) => m.id), days: [], summary: [], payments: [] }),
    addPlaceholder: async (trip, name) => { calls.push(['add', trip, name]); return { id: 'q', nickname: name, is_placeholder: true } },
    deletePlaceholder: async (trip, id) => { calls.push(['delete', trip, id]) },
    setSettlementCadence: async (trip, c) => { calls.push(['cadence', trip, c]) },
    updateTripDates: async (trip, d) => { calls.push(['dates', trip, d.end_date]) },
    updateTripNickname: async () => {},
    updateTripName: async () => {},
    ...overrides,
  }
}

test('api: placeholder, claim and cadence endpoints', async () => {
  const calls = []
  const api = loadApi(calls)
  await api.addPlaceholder('t', '阿周')
  await api.deletePlaceholder('t', 'p 1')
  await api.claimPlaceholder('tok/en', 'p')
  await api.setSettlementCadence('t', 'trip')
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.data && JSON.stringify(c.data)]), [
    ['POST', '/v1/trips/t/placeholders', '{"nickname":"阿周"}'],
    ['DELETE', '/v1/trips/t/placeholders/p%201', undefined],
    ['POST', '/v1/trip-invites/tok%2Fen/claim', '{"placeholder_id":"p"}'],
    ['PATCH', '/v1/trips/t/settlement-cadence', '{"settlement_cadence":"trip"}'],
  ])
})

test('api: a whole-trip cadence is sent with its dates when the trip is created', async () => {
  const calls = []
  const api = loadApi(calls, (o) => o.path.endsWith('/capabilities') ? { client_trip_id: true } : { id: 'x' })
  await api.createTrip('札幌', 'JPY', 'id-1', { settlement_cadence: 'trip', start_date: '2026-11-13', end_date: '2026-11-16' })
  await api.createTrip('东京', 'JPY', 'id-2')
  const posts = calls.filter((c) => c.method === 'POST').map((c) => plain(c.data))
  assert.equal(posts[0].settlement_cadence, 'trip')
  assert.equal(posts[0].end_date, '2026-11-16')
  // A daily trip sends the same body as before.
  assert.deepEqual(Object.keys(posts[1]).sort(), ['client_id', 'default_currency', 'name', 'timezone_offset_minutes'])
})

test('trip detail: any member adds a placeholder by name; full trips cannot', async () => {
  const api = tripApi()
  const p = detailPage(api)
  await p.onLoad({ tripId: 't' })
  assert.equal(p.data.canAddMember, true)
  assert.equal(p.data.memberRows.find((m) => m.id === 'p').role, '占位成员')
  p.onPlaceholderName({ detail: { value: '   ' } })
  await p.addPlaceholder()
  assert.equal(api.calls.length, 0)
  assert.match(p.data.memberError, /名字/)
  p.onPlaceholderName({ detail: { value: ' Mia ' } })
  api.members.push({ id: 'q', is_current: false, is_placeholder: true, nickname: 'Mia' })
  await p.addPlaceholder()
  assert.deepEqual(api.calls[0], ['add', 't', 'Mia'])
  assert.equal(p.data.placeholderName, '')
  // Six members: the trip is full.
  api.members.push({ id: 'r', nickname: 'R' }, { id: 's', nickname: 'S' })
  await p.reload()
  assert.equal(p.data.canAddMember, false)
})

test('trip detail: deleting a placeholder asks first and shows the server refusal', async () => {
  const api = tripApi()
  const wx = modal([false, true, true])
  const p = detailPage(api, wx)
  await p.onLoad({ tripId: 't' })
  await p.removePlaceholder({ currentTarget: { dataset: { id: 'p' } } })
  assert.equal(api.calls.length, 0)
  assert.match(wx.shown[0].content, /阿周/)
  await p.removePlaceholder({ currentTarget: { dataset: { id: 'p' } } })
  assert.deepEqual(api.calls[0], ['delete', 't', 'p'])
  api.deletePlaceholder = async () => { throw { code: 'PLACEHOLDER_IN_USE', message: '这位成员已有消费或结清记录，不能删除' } }
  await p.removePlaceholder({ currentTarget: { dataset: { id: 'p' } } })
  assert.equal(p.data.memberError, '这位成员已有消费或结清记录，不能删除')
  // Real members have no delete button.
  assert.equal(p.data.memberRows.find((m) => m.id === 'b').removable, false)
})

test('trip detail: the top card shows only transfers that involve me', async () => {
  const api = tripApi({
    getLedger: async () => ({ members: ['a', 'b', 'p'], days: [], payments: [], summary: [
      { currency: 'CNY', amount: '30.00', from_participant_id: 'a', to_participant_id: 'b' },
      { currency: 'CNY', amount: '50.00', from_participant_id: 'p', to_participant_id: 'b' },
    ] }),
  })
  const p = detailPage(api)
  await p.onLoad({ tripId: 't' })
  assert.deepEqual(p.data.summary.map((s) => s.direction), ['你待付小林'])
})

test('trip detail: cadence is the owner\'s; whole-trip needs an end date and is saved after it', async () => {
  const api = tripApi()
  api.listTrips = async () => [{ id: 't', name: '札幌', default_currency: 'CNY', is_owner: true, start_date: '', end_date: '', settlement_cadence: 'daily' }]
  const p = detailPage(api)
  await p.onLoad({ tripId: 't' })
  assert.equal(p.data.cadence, 'daily')
  p.chooseCadence({ currentTarget: { dataset: { cadence: 'trip' } } })
  await p.saveManage()
  assert.equal(api.calls.filter((c) => c[0] === 'cadence').length, 0)
  assert.match(p.data.error, /结束日期/)
  p.onDates({ detail: { start: '2026-11-13', end: '2026-11-16' } })
  await p.saveManage()
  const order = api.calls.map((c) => c[0])
  assert.ok(order.lastIndexOf('dates') < order.indexOf('cadence'), 'the end date is saved before whole-trip cadence')
})

test('trip detail: going back to daily is saved before the end date is cleared', async () => {
  const api = tripApi()
  api.listTrips = async () => [{ id: 't', name: '札幌', default_currency: 'CNY', is_owner: true, start_date: '2026-11-13', end_date: '2026-11-16', settlement_cadence: 'trip' }]
  const p = detailPage(api)
  await p.onLoad({ tripId: 't' })
  assert.equal(p.data.cadence, 'trip')
  p.chooseCadence({ currentTarget: { dataset: { cadence: 'daily' } } })
  p.onDates({ detail: { start: '', end: '' } })
  await p.saveManage()
  assert.deepEqual(api.calls.map((c) => c[0]), ['cadence', 'dates'])
})

test('trip detail: members who are not the owner cannot change cadence', async () => {
  const api = tripApi()
  const p = detailPage(api)
  await p.onLoad({ tripId: 't' })
  p.chooseCadence({ currentTarget: { dataset: { cadence: 'trip' } } })
  assert.equal(p.data.cadence, 'daily')
})

function invitePage(api, wx = {}) {
  let definition
  vm.runInNewContext(read('pages/trip-invite/index.js'), { Page(v) { definition = v }, require() { return api }, wx: { showToast() {}, redirectTo() {}, ...wx }, Promise, module: { exports: {} } })
  return { ...definition, data: { ...definition.data }, setData(v) { this.data = { ...this.data, ...v } } }
}

function inviteApi() {
  const calls = []
  return {
    calls,
    ensureAuthenticated: async () => {},
    getTripInvite: async () => ({ trip_id: 't', name: '札幌', already_member: false, expires_at: '2026-12-02T00:00:00Z', placeholders: [{ id: 'p', nickname: '阿周' }, { id: 'q', nickname: 'Mia' }] }),
    acceptTripInvite: async () => { calls.push(['accept']) },
    claimPlaceholder: async (token, id) => { calls.push(['claim', token, id]) },
  }
}

test('invite: with placeholders the newcomer picks who they are; joining as new is the default', async () => {
  const api = inviteApi()
  const p = invitePage(api)
  await p.onLoad({ token: 'tok' })
  assert.deepEqual(plain(p.data.choices).map((c) => c.label), ['作为新成员加入', '我是 阿周', '我是 Mia'])
  assert.equal(p.data.choice, '')
  p.setData({myTripName:'鸡'})
  await p.joinTrip()
  assert.deepEqual(api.calls, [['accept']])
})

test('invite: claiming asks to confirm, because it cannot be undone', async () => {
  const api = inviteApi()
  const wx = modal([false, true])
  let url = ''
  const p = invitePage(api, { ...wx, redirectTo(o) { url = o.url } })
  await p.onLoad({ token: 'tok' })
  p.pickChoice({ currentTarget: { dataset: { id: 'p' } } })
  p.setData({myTripName:'鸡'})
  await p.joinTrip()
  assert.equal(api.calls.length, 0)
  assert.match(wx.shown[0].title, /阿周/)
  assert.match(wx.shown[0].content, /不能撤销/)
  await p.joinTrip()
  assert.deepEqual(api.calls, [['claim', 'tok', 'p']])
  assert.match(url, /trip-detail/)
})

test('invite: a placeholder taken meanwhile reloads the choices', async () => {
  const api = inviteApi()
  let loads = 0
  const original = api.getTripInvite
  api.getTripInvite = async () => { loads++; return original() }
  api.claimPlaceholder = async () => { throw { code: 'PLACEHOLDER_UNAVAILABLE', message: '这位成员已被认领或删除，请重新选择' } }
  const p = invitePage(api, modal([true]))
  await p.onLoad({ token: 'tok' })
  p.pickChoice({ currentTarget: { dataset: { id: 'p' } } })
  p.setData({myTripName:'鸡'})
  await p.joinTrip()
  assert.equal(loads, 2)
  assert.equal(p.data.choice, '')
  assert.equal(p.data.error, '这位成员已被认领或删除，请重新选择')
})

function createPage(api, wx = {}) {
  let definition
  const m = { exports: {} }
  const fullWx = { showToast() {}, redirectTo(o) { fullWx.url = o.url }, ...wx }
  vm.runInNewContext(read('services/ledger-view.js'), { module: m, wx: fullWx, Date, Promise, require(n) { return n === './api' ? api : require('../services/' + n) } })
  vm.runInNewContext(read('pages/trip-create/index.js'), { Page(d) { definition = d }, require(n) { return n.includes('ledger-view') ? m.exports : api }, wx: fullWx, Date, Promise })
  return { page: { ...definition, data: plain(definition.data), setData(c) { Object.assign(this.data, c) } }, wx: fullWx }
}

test('create: daily is the default; whole-trip needs an end date and is sent on creation', async () => {
  const created = []
  const dates = []
  const api = { listTrips: async () => [], createTrip: async (...args) => { created.push(args); return { id: 'n' } }, updateTripDates: async (...a) => dates.push(a) }
  const { page } = createPage(api)
  assert.equal(page.data.cadence, 'daily')
  page.onName({ detail: { value: '札幌' } })
  page.onMyTripName({ detail: { value: '鸡' } })
  page.chooseCadence({ currentTarget: { dataset: { cadence: 'trip' } } })
  await page.createTrip()
  assert.equal(created.length, 0)
  assert.match(page.data.error, /结束日期/)
  page.onDates({ detail: { start: '2026-11-13', end: '2026-11-16' } })
  await page.createTrip()
  assert.deepEqual(plain(created[0][3]), { settlement_cadence: 'trip', start_date: '2026-11-13', end_date: '2026-11-16' })
  assert.equal(dates.length, 0)
})
