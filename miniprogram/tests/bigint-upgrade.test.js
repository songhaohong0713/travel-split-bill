const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

test('missing BigInt shows the iOS upgrade prompt and skips startup', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8')
  assert.equal(source.indexOf('||='), -1)
  assert.equal(source.indexOf('?.'), -1)
  assert.equal(/\b0n\b/.test(source), false)

  let definition
  const prompts = []
  let cloudInits = 0
  vm.runInNewContext(source, {
    App(config) { definition = config },
    BigInt: undefined,
    wx: {
      showModal(options) { prompts.push(options) },
      cloud: { init() { cloudInits += 1 } },
    },
    require() { throw new Error('startup should stop before loading other modules') },
  })

  definition.onLaunch()
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].content, '请将系统升级到 iOS 14 或以上后使用')
  assert.equal(cloudInits, 0)
})

test('published mini program files contain no BigInt literals', () => {
  const root = path.join(__dirname, '..')
  const files = []
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name)
      if (fs.statSync(full).isDirectory()) {
        if (name !== 'tests') walk(full)
      } else if (name.endsWith('.js')) {
        files.push(full)
      }
    }
  }
  walk(root)
  const literal = /(?<![\w$])-?\d+n\b/
  const hits = files.filter((file) => literal.test(fs.readFileSync(file, 'utf8')))
    .map((file) => path.relative(root, file))
  assert.deepEqual(hits, [])
})
