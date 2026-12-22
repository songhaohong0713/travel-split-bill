const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function quotaError() {
  const error = new Error('setStorageSync:fail exceed storage max size')
  error.errMsg = 'setStorageSync:fail exceed storage max size'
  return error
}

function memoryWx(storage, { failWrites } = {}) {
  return {
    getStorageSync: (key) => storage[key],
    setStorageSync: (key, value) => {
      if (failWrites && failWrites(key, value, storage)) throw quotaError()
      storage[key] = value
    },
    removeStorageSync: (key) => { delete storage[key] },
    getStorageInfoSync: () => ({ keys: Object.keys(storage) }),
  }
}

function loadOffline(storage, options) {
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/offline-trips.js'), 'utf8'), {
    module,
    exports: module.exports,
    wx: memoryWx(storage, options),
    Promise,
    Date,
    Math,
  })
  return module.exports
}

function loadApi({ storage, callContainer, failWrites }) {
  const module = { exports: {} }
  const wx = {
    ...memoryWx(storage, { failWrites }),
    login: (options) => options.success({ code: 'wx-code' }),
    base64ToArrayBuffer: (value) => Uint8Array.from(Buffer.from(value, 'base64')).buffer,
    cloud: { callContainer },
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../services/api.js'), 'utf8'), {
    getApp() { return { globalData: { cloudEnvId: 'test-env', cloudService: 'travel-split-api' } } },
    wx,
    module,
    exports: module.exports,
    Promise,
    Date,
    Math,
    console,
    require(name) {
      if (String(name).includes('offline-trips')) return loadOffline(storage, { failWrites })
      return { forAccount() {} }
    },
  })
  return module.exports
}

test('ledger cache quota failure still returns the server ledger', async () => {
  const storage = { access_token: 'token', 'travel:v2:account': 'a' }
  const api = loadApi({
    storage,
    failWrites: (key) => String(key).indexOf('travel:v2:ledger:') === 0,
    callContainer(options) {
      options.success({
        statusCode: 200,
        data: { data: { contract_version: 2, days: [{ date: '2026-12-21' }], payments: [], members: ['a'] } },
      })
    },
  })
  const ledger = await api.getLedger('trip-1')
  assert.equal(ledger.days[0].date, '2026-12-21')
  assert.equal(storage['travel:v2:ledger:a:trip-1'], undefined)
})

test('ledger cache keeps only the most recent trips', () => {
  const storage = { 'travel:v2:account': 'a' }
  const offline = loadOffline(storage)
  for (let i = 1; i <= offline.LEDGER_CACHE_LIMIT + 2; i++) {
    offline.cacheLedger('trip-' + i, { days: [i] })
  }
  assert.equal(offline.readLedger('trip-1'), null)
  assert.equal(offline.readLedger('trip-2'), null)
  assert.deepEqual(offline.readLedger('trip-3'), { days: [3] })
  assert.deepEqual(offline.readLedger('trip-' + (offline.LEDGER_CACHE_LIMIT + 2)), { days: [offline.LEDGER_CACHE_LIMIT + 2] })
})

test('login retries token storage after clearing ledger cache', async () => {
  const storage = {
    'travel:v2:account': 'a',
    'travel:v2:ledger:a:trip-1': { days: [] },
    'travel:v2:ledger-index:a': ['trip-1'],
  }
  let accessWrites = 0
  const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'a' })).toString('base64url') + '.signature'
  const api = loadApi({
    storage,
    failWrites: (key) => {
      if (key !== 'access_token') return false
      accessWrites += 1
      return accessWrites === 1
    },
    callContainer(options) {
      options.success({ statusCode: 200, data: { data: { access_token: token, refresh_token: 'refresh-1' } } })
    },
  })
  await api.login()
  assert.equal(storage.access_token, token)
  assert.equal(storage.refresh_token, 'refresh-1')
  assert.equal(storage['travel:v2:ledger:a:trip-1'], undefined)
})

test('failed ledger cache write drops the stale cached ledger', () => {
  const storage = {
    'travel:v2:account': 'a',
    'travel:v2:ledger:a:trip-1': { days: [{ date: 'old' }] },
    'travel:v2:ledger-index:a': ['trip-1'],
  }
  const offline = loadOffline(storage, {
    failWrites: (key) => key === 'travel:v2:ledger:a:trip-1',
  })
  offline.cacheLedger('trip-1', { days: [{ date: 'new' }] })
  assert.equal(offline.readLedger('trip-1'), null)
})

test('account switch fails closed when storage stays full', () => {
  const storage = { 'travel:v2:account': 'a' }
  const offline = loadOffline(storage, {
    failWrites: (key) => key === 'travel:v2:account',
  })
  assert.throws(() => offline.setAccount('b'), (error) => error.code === 'STORAGE_FULL')
  assert.equal(offline.account(), 'a')
})

test('legacy ledger caches are adopted into the eviction index', () => {
  const storage = { 'travel:v2:account': 'a' }
  for (let i = 1; i <= 10; i++) storage['travel:v2:ledger:a:legacy-' + i] = { days: [i] }
  const offline = loadOffline(storage)
  offline.adoptLegacyLedgers()
  const kept = Object.keys(storage).filter((key) => key.indexOf('travel:v2:ledger:a:') === 0)
  assert.equal(kept.length, offline.LEDGER_CACHE_LIMIT)
})

test('login fails when the account key cannot be stored', async () => {
  const storage = { 'travel:v2:account': 'a' }
  const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'b' })).toString('base64url') + '.signature'
  const api = loadApi({
    storage,
    failWrites: (key) => key === 'travel:v2:account',
    callContainer(options) {
      options.success({ statusCode: 200, data: { data: { access_token: token, refresh_token: 'refresh-b' } } })
    },
  })
  await assert.rejects(() => api.login(), (error) => error.code === 'STORAGE_FULL')
  assert.equal(storage['travel:v2:account'], 'a')
})

test('token refresh retries storage after a quota error', async () => {
  const storage = {
    access_token: 'old',
    refresh_token: 'refresh-old',
    'travel:v2:account': 'a',
    'travel:v2:ledger:a:trip-1': { days: [] },
    'travel:v2:ledger-index:a': ['trip-1'],
  }
  let accessWrites = 0
  const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'a' })).toString('base64url') + '.signature'
  const api = loadApi({
    storage,
    failWrites: (key) => {
      if (key !== 'access_token') return false
      accessWrites += 1
      return accessWrites === 1
    },
    callContainer(options) {
      options.success({ statusCode: 200, data: { data: { access_token: token, refresh_token: 'refresh-2' } } })
    },
  })
  await api.ensureAuthenticated(true)
  assert.equal(storage.access_token, token)
  assert.equal(storage.refresh_token, 'refresh-2')
})

test('a failed account switch never leaves the new login with the old account', async () => {
  for (const failing of ['travel:v2:account', 'access_token', 'refresh_token']) {
    const storage = { access_token: 'token-a', refresh_token: 'refresh-a', 'travel:v2:account': 'a' }
    const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'b' })).toString('base64url') + '.signature'
    const api = loadApi({
      storage,
      failWrites: (key) => key === failing,
      callContainer(options) {
        options.success({ statusCode: 200, data: { data: { access_token: token, refresh_token: 'refresh-b' } } })
      },
    })
    await assert.rejects(() => api.login())
    if (storage.access_token) {
      assert.equal(storage.access_token, token)
      assert.equal(storage['travel:v2:account'], 'b')
    }
    assert.notEqual(storage.refresh_token, 'refresh-a')
  }
})
