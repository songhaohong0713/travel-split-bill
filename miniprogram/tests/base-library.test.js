const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('project config pins the developer-tools base library to 2.23.0', () => {
  const config = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'project.config.json'), 'utf8'),
  )
  assert.equal(config.libVersion, '2.23.0')
})
