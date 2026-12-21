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
