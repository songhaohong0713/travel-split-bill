const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function loadApi(calls) {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/api.js'), 'utf8'), {
    getApp() { return { globalData: { cloudEnvId: 'test-env', cloudService: 'travel-split-api' } } },
    wx: {
      getStorageSync() { return 'token' },
      cloud: {
        callContainer(options) {
          calls.push(options)
          options.success({ statusCode: 201, data: { data: { id: 'ok' } } })
        },
      },
    },
    require() { return { isLocalTrip: () => false } },
    module,
    exports: module.exports,
    Promise,
    Date,
    Math,
  })
  return module.exports
}

function loadSettle() {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/settle-actions.js'), 'utf8'), {
    module,
    exports: module.exports,
    require(name) {
      if (String(name).includes('multi-bill')) return require('../services/multi-bill')
      return {}
    },
    Promise,
    Math,
    wx: {},
  })
  return module.exports
}

test('settlement writes reuse a caller-supplied idempotency key', async () => {
  const calls = []
  const api = loadApi(calls)
  const key = '4d7ccd23-cd86-45f8-b11f-d522d0a5ece5'
  await api.markPaid('t', { currency: 'CNY' }, key)
  await api.markPayment('t', { currency: 'CNY' }, key)
  await api.revokePayment('t', 'p1', key)
  await api.publishSettlement('t', { expenses: [] }, key)
  assert.deepEqual(calls.map((call) => call.header['Idempotency-Key']), [key, key, key, key])
})

test('a lost settlement response retries the same body and key', async () => {
  const settle = loadSettle()
  const writes = []
  let previews = 0
  const api = {
    previewPayment: async () => {
      previews += 1
      return {
        dates: ['2026-12-20'],
        token: 'a'.repeat(64),
        transfers: [{ currency: 'CNY', from_participant_id: 'b', to_participant_id: 'a', amount: '10.00' }],
      }
    },
    markPayment: async (_trip, payload, key) => {
      writes.push({ payload, key })
      if (writes.length === 1) throw { code: 'NETWORK_ERROR', message: '网络不可用' }
      return { id: 'p1' }
    },
  }
  const view = { currency: 'CNY', amount: '10.00', from: { id: 'b' }, to: { id: 'a' } }
  let attempt = null
  try {
    await settle.perform({ api, tripId: 't', view, kind: 'confirm' })
  } catch (error) {
    attempt = error.attempt
  }
  assert.equal(previews, 1)
  assert.ok(attempt)
  await settle.perform({ api, tripId: 't', view, kind: 'confirm', attempt })
  assert.equal(previews, 1)
  assert.equal(writes.length, 2)
  assert.equal(writes[0].key, writes[1].key)
  assert.deepEqual(writes[0].payload, writes[1].payload)
})

test('a later settlement of the same transfer uses a new key', async () => {
  const settle = loadSettle()
  const keys = []
  const api = {
    previewPayment: async () => ({
      dates: ['2026-12-20'],
      token: 'b'.repeat(64),
      transfers: [{ currency: 'CNY', from_participant_id: 'b', to_participant_id: 'a', amount: '10.00' }],
    }),
    markPayment: async (_trip, _payload, key) => {
      keys.push(key)
      return { id: 'p' + keys.length }
    },
  }
  const view = { currency: 'CNY', amount: '10.00', from: { id: 'b' }, to: { id: 'a' } }
  await settle.perform({ api, tripId: 't', view, kind: 'confirm' })
  await settle.perform({ api, tripId: 't', view, kind: 'confirm' })
  assert.equal(keys.length, 2)
  assert.notEqual(keys[0], keys[1])
})
