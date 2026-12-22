const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function loadApi({ envId = 'test-env', callContainer, storage = {} } = {}) {
  const module = { exports: {} }
  const wx = {
    getStorageSync: (key) => storage[key],
    setStorageSync: (key, value) => { storage[key] = value },
    cloud: { callContainer },
  }
  const context = {
    getApp() { return { globalData: { cloudEnvId: envId, cloudService: 'travel-split-api' } } },
    wx,
    module,
    exports: module.exports,
    Promise,
    Date,
    Math,
    console,
    require(name) {
      if (!String(name).includes('offline-trips')) return {}
      const offline = { exports: {} }
      vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/offline-trips.js'), 'utf8'), {
        module: offline,
        exports: offline.exports,
        wx,
        Promise,
        Date,
        Math,
      })
      return offline.exports
    },
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/api.js'), 'utf8'), context)
  return { api: module.exports, storage, offline: context.require('./offline-trips') }
}

function pendingTrips(offline) {
  return offline.pending()
}

test('unset cloud env does not create a local trip', async () => {
  const { api, offline } = loadApi({
    envId: 'REPLACE_WITH_CLOUDBASE_ENV_ID',
    callContainer() { throw new Error('callContainer should not run') },
  })
  await assert.rejects(api.createTrip('东京', 'CNY', 'id-unset'), (error) => error.code === 'CLOUD_ENV_UNSET')
  assert.equal(pendingTrips(offline).length, 0)
})

test('TypeError does not create a local trip', async () => {
  const { api, offline } = loadApi({
    callContainer() { throw new TypeError('wx.cloud.callContainer is not a function') },
  })
  await assert.rejects(api.createTrip('东京', 'CNY', 'id-type'), (error) => error instanceof TypeError)
  assert.equal(pendingTrips(offline).length, 0)
})

test('5xx does not create a local trip', async () => {
  const { api, offline } = loadApi({
    callContainer(options) {
      options.success({ statusCode: 503, data: { error: { code: 'UNAVAILABLE', message: '服务暂时异常' } } })
    },
  })
  await assert.rejects(api.createTrip('东京', 'CNY', 'id-5xx'), (error) => error.statusCode === 503)
  assert.equal(pendingTrips(offline).length, 0)
})

test('network failure still queues a local trip', async () => {
  const { api, offline } = loadApi({
    callContainer(options) {
      options.fail({ errMsg: 'cloud.callContainer:fail timeout' })
    },
  })
  const trip = await api.createTrip('东京', 'CNY', 'id-offline')
  assert.equal(trip.id, 'id-offline')
  assert.equal(trip.offline, true)
  assert.equal(pendingTrips(offline).length, 1)
})

test('callContainer timeout code queues a local trip', async () => {
  const { api, offline } = loadApi({
    callContainer(options) {
      options.fail({ errMsg: 'cloud.callContainer:fail', errCode: 102002 })
    },
  })
  const trip = await api.createTrip('东京', 'CNY', 'id-timeout')
  assert.equal(trip.offline, true)
  assert.equal(pendingTrips(offline).length, 1)
})

test('missing cloud environment does not create a local trip', async () => {
  const { api, offline } = loadApi({
    callContainer(options) {
      options.fail({ errMsg: 'cloud.callContainer:fail Environment not found', errCode: -601027 })
    },
  })
  await assert.rejects(api.createTrip('东京', 'CNY', 'id-env'), (error) => error.code === 'REQUEST_FAILED')
  assert.equal(pendingTrips(offline).length, 0)
})
