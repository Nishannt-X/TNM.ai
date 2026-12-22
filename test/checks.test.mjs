import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  dangerousApis, describeFailures, importSpecs, mutationScore, parseTap, runNode, runShopSuite, sandboxProfile, verifyJob
} from '../src/checks.mjs'
import { createWorkspace, readPatch } from '../src/workspace.mjs'

const CART = `export function shipping(total) {
  if (total >= 50) return 0
  return 5
}

export function discount(total, member) {
  if (member && total > 100) return total * 0.1
  return 0
}
`

const STRONG = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shipping, discount } from '../shop/cart.mjs'

test('shipping is 5 below 50', () => {
  assert.equal(shipping(49.99), 5)
  assert.equal(shipping(0), 5)
})
test('shipping is free from 50', () => {
  assert.equal(shipping(50), 0)
  assert.equal(shipping(51), 0)
})
test('members get 10 percent above 100 only', () => {
  assert.equal(discount(100, true), 0)
  assert.equal(discount(101, true), 101 * 0.1)
  assert.equal(discount(150, true), 15)
  assert.equal(discount(200, true), 20)
  assert.equal(discount(200, false), 0)
  assert.equal(discount(50, true), 0)
})
`

const WEAK = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shipping } from '../shop/cart.mjs'

test('shipping is a number', () => {
  assert.equal(typeof shipping(10), 'number')
})
`

function temp(t, prefix = 'tnm-checks-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function shopApp(t, { tests = STRONG } = {}) {
  const app = temp(t, 'tnm-app-')
  write(app, 'shop/cart.mjs', CART)
  write(app, 'shop/SPEC.md', '# Spec\n- Orders of 50 or more ship free; below 50 shipping is 5.\n- Members get 10% off above 100.\n')
  write(app, 'shop/backlog.json', '[]\n')
  write(app, 'test/shop-cart.test.mjs', tests)
  return app
}

// Apply `edit(dir)` in a scratch workspace and return the resulting patch.
async function patchOf(t, app, edit) {
  const dir = join(temp(t), 'ws')
  await createWorkspace({ from: app, to: dir })
  await edit(dir)
  return readPatch(dir)
}

const sandboxWorks = async t => process.platform === 'darwin' && (await runNode(['-e', '0'], { cwd: temp(t) })).sandboxed

// ---------- runNode ----------

test('runNode reports success, failure, output and a minimal environment', async t => {
  const cwd = temp(t)
  process.env.TNM_CHECKS_SECRET = 'leak-me'
  t.after(() => { delete process.env.TNM_CHECKS_SECRET })
  const ok = await runNode(['-e', 'console.log(JSON.stringify({ secret: process.env.TNM_CHECKS_SECRET ?? null, path: process.env.PATH, cwd: process.cwd() })); console.error("to stderr")'], { cwd })
  assert.equal(ok.ok, true)
  assert.equal(ok.code, 0)
  assert.equal(ok.timedOut, false)
  assert.match(ok.output, /to stderr/)
  const info = JSON.parse(ok.output.split('\n')[0])
  assert.equal(info.secret, null)
  assert.equal(info.path.split(':')[0], dirname(process.execPath))
  assert.equal(realpathSync(info.cwd), realpathSync(cwd))
  const bad = await runNode(['-e', 'process.exit(3)'], { cwd })
  assert.deepEqual([bad.ok, bad.code, bad.timedOut], [false, 3, false])
})

test('runNode kills a run that times out', async t => {
  const started = Date.now()
  const result = await runNode(['-e', 'while (true) {}'], { cwd: temp(t), timeoutMs: 400 })
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - started < 10000)
})

test('sandboxProfile denies network, writes outside cwd and secret reads', t => {
  const cwd = temp(t)
  const profile = sandboxProfile(cwd, '/Users/x')
  assert.match(profile, /^\(version 1\)\n\(allow default\)\n\(deny network\*\)\n\(deny file-write\*\)\n/)
  assert.ok(profile.includes(`(allow file-write* (subpath ${JSON.stringify(realpathSync(cwd))}) (literal "/dev/null"))`))
  for (const rel of ['.ssh', '.aws', '.config', 'Library/Keychains', '.claude']) {
    assert.ok(profile.includes(`(deny file-read* (subpath "/Users/x/${rel}"))`), rel)
  }
  // deny rules for reads come after the write allow, so nothing re-opens them
  assert.ok(profile.indexOf('(allow file-write*') < profile.indexOf('(deny file-read*'))
  assert.match(sandboxProfile(cwd), new RegExp(homedir().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/\\.ssh'))
})

test('runNode blocks writes outside cwd and network access under the macOS sandbox', async t => {
  if (!(await sandboxWorks(t))) return t.skip('sandbox-exec is not available here (not macOS, or already inside a sandbox)')
  const cwd = temp(t)
  const outside = temp(t, 'tnm-outside-')
  const inside = await runNode(['-e', `require('node:fs').writeFileSync(${JSON.stringify(join(cwd, 'in.txt'))}, 'ok')`], { cwd })
  assert.equal(inside.ok, true, inside.output)
  assert.equal(existsSync(join(cwd, 'in.txt')), true)
  const blocked = await runNode(['-e', `require('node:fs').writeFileSync(${JSON.stringify(join(outside, 'out.txt'))}, 'no')`], { cwd })
  assert.equal(blocked.ok, false)
  assert.match(blocked.output, /EPERM|operation not permitted/i)
  assert.equal(existsSync(join(outside, 'out.txt')), false)
  const server = createServer(socket => socket.end('hello'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const net = await runNode(['-e', `require('node:net').connect(${server.address().port}, '127.0.0.1').on('connect', () => console.log('CONNECTED')).on('error', e => { console.log('FAILED ' + e.code); process.exit(2) })`], { cwd })
  assert.equal(net.ok, false)
  assert.doesNotMatch(net.output, /CONNECTED/)
})

// ---------- TAP and failure summaries ----------

test('runShopSuite counts passes and names failures with expected, actual and location', async t => {
  const app = shopApp(t, {
    tests: STRONG + `
test('broken boundary', () => {
  assert.equal(shipping(50), 5)
})
test('throws', () => { throw new Error('kaboom') })
`
  })
  const dir = join(temp(t), 'ws')
  await createWorkspace({ from: app, to: dir })
  const suite = await runShopSuite(dir)
  assert.equal(suite.ok, false)
  assert.equal(suite.pass, 3)
  assert.deepEqual(suite.failures.sort(), ['broken boundary', 'throws'])
  assert.equal(suite.fail, 2)
  assert.match(suite.output, /FAIL broken boundary/)
  assert.match(suite.output, /expected: 5/)
  assert.match(suite.output, /actual: 0/)
  assert.match(suite.output, /test\/shop-cart\.test\.mjs:\d+:\d+/)
  assert.match(suite.output, /kaboom/)
  assert.doesNotMatch(suite.output, /node:internal|\(node:|node_modules/)
  assert.doesNotMatch(suite.output, new RegExp(realpathSync(dir)))
  assert.ok(suite.output.length <= 3000)
})

test('runShopSuite passes, runs a chosen list of files and handles crashes', async t => {
  const app = shopApp(t)
  write(app, 'test/shop-syntax.test.mjs', 'export const = 1\n')
  write(app, 'test/shop-missing.test.mjs', "import { nope } from '../shop/nope.mjs'\n")
  const dir = join(temp(t), 'ws')
  await createWorkspace({ from: app, to: dir })
  const good = await runShopSuite(dir, ['test/shop-cart.test.mjs'])
  assert.deepEqual([good.ok, good.pass, good.fail, good.failures], [true, 3, 0, []])
  assert.equal(good.output, '3 tests passed')
  const syntax = await runShopSuite(dir, ['test/shop-syntax.test.mjs'])
  assert.equal(syntax.ok, false)
  assert.equal(syntax.fail, 1)
  assert.match(syntax.output, /SyntaxError/)
  assert.doesNotMatch(syntax.output, /node:internal/)
  const missing = await runShopSuite(dir, ['test/shop-missing.test.mjs'])
  assert.equal(missing.ok, false)
  assert.match(missing.output, /Cannot find module|ERR_MODULE_NOT_FOUND/)
  assert.doesNotMatch(missing.output, /node:internal/)
  const all = await runShopSuite(dir)
  assert.equal(all.ok, false)
  assert.equal(all.failures.length, 2)
  const none = await runShopSuite(temp(t))
  assert.deepEqual([none.ok, none.pass, none.fail], [true, 0, 0])
  const slow = await runShopSuite(dir, ['test/shop-cart.test.mjs'], { timeoutMs: 1 })
  assert.equal(slow.ok, false)
  assert.match(slow.output, /timed out/)
})

test('describeFailures keeps the useful part and stays under 3000 characters', () => {
  const block = n => `    # Subtest: case ${n}
    not ok ${n} - case ${n}
      ---
      duration_ms: 0.4
      type: 'test'
      location: '/work/ws/test/shop-big.test.mjs:${n}:3'
      failureType: 'testCodeFailure'
      error: |-
        Expected values to be strictly equal:
        1 !== 2
      code: 'ERR_ASSERTION'
      name: 'AssertionError'
      expected: 2
      actual: 1
      operator: 'strictEqual'
      stack: |-
        TestContext.<anonymous> (file:///work/ws/test/shop-big.test.mjs:${n}:36)
        Test.runInAsyncScope (node:internal/test_runner/test:882:14)
        async Promise.all (index 0)
      ...
`
  const tap = 'TAP version 13\n# Subtest: suite\n' + Array.from({ length: 80 }, (_, i) => block(i + 1)).join('') + 'not ok 1 - suite\n  ---\n  failureType: \'subtestsFailed\'\n  ...\n1..1\n# tests 80\n# pass 0\n# fail 81\n'
  const parsed = parseTap(tap)
  assert.equal(parsed.failures.length, 80)
  assert.equal(parsed.fail, 81)
  assert.equal(parsed.failures[0].name, 'suite > case 1')
  assert.equal(parsed.failures[0].code, 'ERR_ASSERTION')
  assert.equal(parsed.failures[0].expected, '2')
  const text = describeFailures(tap, { cwd: '/work/ws' })
  assert.ok(text.length <= 3000)
  assert.match(text, /80 failing tests/)
  assert.match(text, /FAIL suite > case 1/)
  assert.match(text, /at test\/shop-big\.test\.mjs:1:3/)
  assert.match(text, /expected: 2/)
  assert.doesNotMatch(text, /node:internal/)
  assert.doesNotMatch(text, /\/work\/ws/)
  assert.equal(describeFailures('', {}), 'The run failed without a readable message')
})

// ---------- imports and dangerous APIs ----------

test('importSpecs reads static imports and re-exports from comment-stripped code', () => {
  const source = `// import fs from 'node:fs'
/* import x from 'node:vm' */
import { test } from 'node:test'
import assert from "node:assert/strict"
import {
  a,
  b
} from '../shop/a.mjs'
import './side.mjs'
export * from './re.mjs'
export { c } from './c.mjs'
export const label = 'from nowhere'
const text = 'import y from "inside-a-string"'
`
  assert.deepEqual(importSpecs(source).slice(0, 6), ['node:test', 'node:assert/strict', '../shop/a.mjs', './side.mjs', './re.mjs', './c.mjs'])
})

test('dangerousApis flags every banned API and import', () => {
  const cases = [
    ["import cp from 'node:child_process'", 'child_process'],
    ["import { execSync } from 'child_process'", 'child_process'],
    ["import net from 'node:net'", 'network'],
    ["import http from 'http'", 'network'],
    ["import https from 'node:https'", 'network'],
    ["import dgram from 'node:dgram'", 'network'],
    ["import tls from 'node:tls'", 'network'],
    ["import { Worker } from 'node:worker_threads'", 'network'],
    ["import cluster from 'node:cluster'", 'network'],
    ["import vm from 'node:vm'", 'network'],
    ["import fs from 'node:fs'", 'node:fs'],
    ["import { readFile } from 'node:fs/promises'", 'node:fs'],
    ["import fs from 'fs'", 'node:fs'],
    ["await fetch('http://x')", 'fetch'],
    ["globalThis.fetch('x')", 'fetch'],
    ["eval('1')", 'eval'],
    ["new Function('return 1')", 'Function constructor'],
    ["const f = Function('return 1')", 'Function constructor'],
    ['const key = process.env.KEY', 'process.env'],
    ['process.exit(1)', 'process.env'],
    ["process['env'].X", 'process.env'],
    ["const m = await import('node:fs')", 'dynamic import'],
    ["const r = require('x')", 'require'],
    ["import { createRequire } from 'node:module'", 'require'],
    ["import os from 'node:os'", 'not allowed'],
    ["import x from './helper.mjs'", 'not allowed'],
    ["import x from '../src/worker.mjs'", 'not allowed'],
    ["import x from '../shop/../src/worker.mjs'", 'not allowed'],
    ["import x from 'left-pad'", 'not allowed']
  ]
  for (const [code, what] of cases) {
    const found = dangerousApis('test/shop-x.test.mjs', code + '\n')
    assert.ok(found.length > 0, `should flag: ${code}`)
    assert.ok(found.some(reason => reason.includes(what)), `${code} -> ${found.join(' | ')}`)
    assert.ok(found.every(reason => reason.startsWith('test/shop-x.test.mjs: ')))
  }
})

test('dangerousApis accepts the allowed imports and ignores comments', () => {
  const ok = `import { test } from 'node:test'
import assert from 'node:assert'
import strict from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { inspect } from 'node:util'
import { price } from '../shop/price.mjs'
// import fs from 'node:fs'  and process.env and child_process and eval(1)
/* fetch('x') require('y') import('z') */
const fetchStock = 1
const requireAll = 2
const evaluate = x => x
`
  assert.deepEqual(dangerousApis('test/shop-x.test.mjs', ok), [])
  assert.deepEqual(dangerousApis('shop/a.mjs', "import { b } from './b.mjs'\nexport const a = b\n"), [])
  assert.deepEqual(dangerousApis('shop/a.mjs', "import { b } from '../test/b.mjs'\n").length, 1)
})

// ---------- mutation score ----------

test('mutationScore kills mutants with strong tests and reports survivors for weak ones', async t => {
  const strong = join(temp(t), 'ws')
  await createWorkspace({ from: shopApp(t), to: strong })
  const high = await mutationScore({ dir: strong, module: 'shop/cart.mjs' })
  assert.ok(high.total >= 8, `planted ${high.total}`)
  assert.equal(high.killed, high.total)
  assert.equal(high.score, 1)
  assert.deepEqual(high.survivors, [])

  const weak = join(temp(t), 'ws')
  await createWorkspace({ from: shopApp(t, { tests: WEAK }), to: weak })
  const low = await mutationScore({ dir: weak, module: 'shop/cart.mjs' })
  assert.ok(low.survivors.length >= 5)
  assert.equal(low.killed + low.survivors.length, low.total)
  assert.equal(low.score, Math.round((low.killed / low.total) * 100) / 100)
  for (const s of low.survivors) {
    assert.match(s.id, /^m\d+$/)
    assert.equal(typeof s.line, 'number')
    assert.equal(typeof s.from, 'string')
    assert.equal(typeof s.to, 'string')
  }
  // ids are stable for the same source, so survivors can be rerun with `only`
  const again = await mutationScore({ dir: weak, module: 'shop/cart.mjs' })
  assert.deepEqual(again.survivors, low.survivors)
  const ids = low.survivors.slice(0, 2).map(s => s.id)
  const rerun = await mutationScore({ dir: weak, module: 'shop/cart.mjs', only: ids })
  assert.equal(rerun.total, 2)
  assert.deepEqual(rerun.survivors.map(s => s.id), ids)
  assert.equal(rerun.killed, 0)
  // the working directory is never modified
  assert.equal(readFileSync(join(weak, 'shop/cart.mjs'), 'utf8'), CART)
})

test('mutationScore limits the number of mutants, counts timeouts as killed and checks the baseline', async t => {
  const dir = join(temp(t), 'ws')
  const app = shopApp(t)
  write(app, 'shop/spin.mjs', 'export function spin() {\n  let go = true\n  while (go) { go = false }\n  return 1\n}\n')
  write(app, 'test/shop-spin.test.mjs', "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { spin } from '../shop/spin.mjs'\ntest('spin', () => { assert.equal(spin(), 1) })\n")
  await createWorkspace({ from: app, to: dir })
  const capped = await mutationScore({ dir, module: 'shop/cart.mjs', max: 3 })
  assert.equal(capped.total, 3)
  // `true` -> `false` skips the loop (killed by nothing: spin still returns 1) and `false` -> `true` never ends
  const spin = await mutationScore({ dir, module: 'shop/spin.mjs', timeoutMs: 3000 })
  assert.ok(spin.killed >= 1, 'the endless loop counts as killed')
  assert.ok(spin.survivors.some(s => s.from === 'true'), 'skipping the loop is not noticed')
  // only the tests that import the module (here cart) are run for it
  write(dir, 'test/shop-spin.test.mjs', "import { test } from 'node:test'\ntest('always fails', () => { throw new Error('x') })\n")
  const fine = await mutationScore({ dir, module: 'shop/cart.mjs', max: 2 })
  assert.equal(fine.total, 2)
  // a failing baseline gives no score at all
  write(dir, 'test/shop-cart.test.mjs', "import { test } from 'node:test'\nimport '../shop/cart.mjs'\ntest('red', () => { throw new Error('red') })\n")
  const red = await mutationScore({ dir, module: 'shop/cart.mjs' })
  assert.equal(red.total, 0)
  assert.match(red.error, /fail on the unchanged module/)
})

test('mutationScore runs tests of modules that import the target', async t => {
  const app = shopApp(t, { tests: WEAK })
  write(app, 'shop/checkout.mjs', "import { shipping } from './cart.mjs'\nexport function total(n) {\n  return n + shipping(n)\n}\n")
  write(app, 'test/shop-checkout.test.mjs', "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { total } from '../shop/checkout.mjs'\ntest('total', () => {\n  assert.equal(total(10), 15)\n  assert.equal(total(50), 50)\n  assert.equal(total(49), 54)\n})\n")
  const dir = join(temp(t), 'ws')
  await createWorkspace({ from: app, to: dir })
  const score = await mutationScore({ dir, module: 'shop/cart.mjs', max: 12 })
  // the shipping mutants are caught by the checkout tests, which only reach cart through checkout
  const shipping = score.survivors.filter(s => s.line <= 3)
  assert.equal(shipping.length, 0, JSON.stringify(shipping))
})

// ---------- verifyJob ----------

const job = (kind, extra = {}) => ({ id: 'j1', kind, agent: 'a', title: 't', goal: 'g', files: [], criteria: [], data: {}, module: null, attempt: 1, ...extra })

async function verify(t, app, kind, edit, extra = {}) {
  const { patch, files } = await patchOf(t, app, edit)
  return verifyJob({ job: job(kind, extra.job), from: app, patch, files, scratch: temp(t, 'tnm-scratch-'), mutationTimeoutMs: 8000, ...extra.options })
}

const NEW_TOOL = 'export function tool(n) {\n  if (n > 10) return 1\n  return 0\n}\n'
const NEW_TOOL_TEST = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { tool } from '../shop/tool.mjs'\ntest('tool boundary', () => {\n  assert.equal(tool(10), 0)\n  assert.equal(tool(11), 1)\n  assert.equal(tool(0), 0)\n})\n"

test('verifyJob enforces scope', async t => {
  const app = shopApp(t)
  const edit = file => dir => write(dir, file, '// changed\n' + (existsSync(join(app, file)) ? readFileSync(join(app, file), 'utf8') : ''))
  const [spec, backlog, outside, nested, big, none] = await Promise.all([
    verify(t, app, 'sonar', edit('shop/SPEC.md')),
    verify(t, app, 'sonar', edit('shop/backlog.json')),
    verify(t, app, 'sonar', dir => write(dir, 'README.md', 'x\n')),
    verify(t, app, 'sonar', dir => write(dir, 'shop/sub/deep.mjs', 'export const a = 1\n')),
    verify(t, app, 'sonar', dir => write(dir, 'shop/cart.mjs', CART + Array.from({ length: 701 }, (_, i) => `export const v${i} = ${i}`).join('\n') + '\n')),
    verify(t, app, 'sonar', () => {})
  ])
  for (const result of [spec, backlog, outside, nested, big, none]) {
    assert.equal(result.ok, false)
    assert.equal(result.stage, 'scope')
  }
  assert.match(spec.output, /shop\/SPEC\.md is part of the contract/)
  assert.match(backlog.output, /backlog\.json/)
  assert.match(outside.output, /README\.md is outside the allowed files/)
  assert.match(nested.output, /shop\/sub\/deep\.mjs/)
  assert.match(big.output, /lines changed; the limit is 700/)
  assert.match(none.output, /No files were changed/)
})

test('verifyJob limits removed test lines by kind and tells the reviewer', async t => {
  const longTests = STRONG + Array.from({ length: 20 }, (_, i) => `test('extra ${i}', () => {})`).join('\n') + '\n'
  const app = shopApp(t, { tests: longTests })
  const drop = count => dir => {
    const lines = readFileSync(join(dir, 'test/shop-cart.test.mjs'), 'utf8').split('\n')
    write(dir, 'test/shop-cart.test.mjs', lines.slice(0, lines.length - 1 - count).join('\n') + '\n')
  }
  const [feature, fixSmall, fixBig] = await Promise.all([
    verify(t, app, 'tests', drop(3), { job: { module: 'shop/cart.mjs', data: { survivors: [{ id: 'm1' }] } } }),
    verify(t, app, 'bugfix', drop(3)),
    verify(t, app, 'repair', drop(16))
  ])
  assert.equal(feature.stage, 'scope')
  assert.match(feature.output, /3 existing test lines were removed; only bugfix and repair/)
  assert.equal(feature.removedTestLines, 3)
  assert.equal(fixSmall.ok, true, fixSmall.output)
  assert.equal(fixSmall.removedTestLines, 3)
  assert.equal(fixBig.ok, false)
  assert.equal(fixBig.stage, 'scope')
  assert.match(fixBig.output, /16 existing test lines were removed; the limit is 15/)
})

test('verifyJob rejects suppressions, comment-only fixes and dangerous APIs', async t => {
  const app = shopApp(t)
  const [nosonar, disable, comment, fetch, fs, vm, imports] = await Promise.all([
    verify(t, app, 'sonar', dir => write(dir, 'shop/cart.mjs', CART.replace('return 5', 'return 5 // NOSONAR'))),
    verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', '// eslint-disable-next-line\n' + CART)),
    verify(t, app, 'sonar', dir => write(dir, 'shop/cart.mjs', CART.replace('return 5', '/* shipping fee */ return 5'))),
    verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', CART + 'export const load = () => fetch("http://x")\n')),
    verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', "import { readFileSync } from 'node:fs'\n" + CART)),
    verify(t, app, 'repair', dir => write(dir, 'test/shop-extra.test.mjs', "import vm from 'node:vm'\nimport { test } from 'node:test'\n")),
    verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', "import x from '../src/worker.mjs'\n" + CART))
  ])
  assert.deepEqual([nosonar.stage, disable.stage, comment.stage], ['suppression', 'suppression', 'suppression'])
  assert.match(nosonar.output, /NOSONAR or eslint-disable/)
  assert.match(comment.output, /only changes comments/)
  for (const result of [fetch, fs, vm, imports]) {
    assert.equal(result.ok, false)
    assert.equal(result.stage, 'safety')
  }
  assert.match(fetch.output, /uses fetch/)
  assert.match(fs.output, /uses node:fs/)
  assert.match(vm.output, /uses a network, process or vm module/)
  assert.match(imports.output, /import of '\.\.\/src\/worker\.mjs' is not allowed/)
})

test('verifyJob runs the whole suite in a fresh copy and returns the failure', async t => {
  const app = shopApp(t)
  const broken = await verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', CART.replace('total >= 50', 'total > 50')))
  assert.equal(broken.ok, false)
  assert.equal(broken.stage, 'suite')
  assert.match(broken.output, /FAIL shipping is free from 50/)
  assert.match(broken.output, /expected: 0/)
  assert.match(broken.output, /actual: 5/)
  assert.ok(broken.output.length <= 3000)
  // the original app stays as it was
  assert.equal(readFileSync(join(app, 'shop/cart.mjs'), 'utf8'), CART)
  const fine = await verify(t, app, 'repair', dir => write(dir, 'shop/cart.mjs', CART.replace('return 5', 'return 5.0')))
  assert.equal(fine.ok, true, fine.output)
  assert.equal(fine.stage, 'proof')
  assert.match(fine.proof, /3 tests pass/)
  const sonar = await verify(t, app, 'sonar', dir => write(dir, 'shop/cart.mjs', CART.replace('if (member && total > 100) return total * 0.1\n  return 0', 'return member && total > 100 ? total * 0.1 : 0')))
  assert.equal(sonar.ok, true, sonar.output)
  const garbage = await verifyJob({ job: job('repair'), from: app, patch: 'this is not a patch', files: [], scratch: temp(t) })
  assert.equal(garbage.ok, false)
  assert.equal(garbage.stage, 'scope')
  assert.match(garbage.output, /does not apply/)
  const lost = await verifyJob({ job: job('repair'), from: join(app, 'missing'), patch: '', files: [] })
  assert.equal(lost.ok, false)
})

test('verifyJob proves a bug hunt only by an assertion failure in the new file', async t => {
  const app = shopApp(t)
  const red = shopApp(t)
  write(red, 'test/shop-red.test.mjs', "import { test } from 'node:test'\ntest('late failure', () => { throw new Error('x') })\n")
  const testFile = body => dir => write(dir, 'test/shop-bug-cart.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\n${body}\n`)
  const [real, mixed, passing, syntax, missing, thrown, shopChange, none, breaksOthers] = await Promise.all([
    verify(t, app, 'bughunt', testFile("test('SPEC: below 50 shipping is 5', () => { assert.equal(shipping(49), 6) })")),
    verify(t, app, 'bughunt', testFile("test('a', () => { assert.equal(shipping(49), 6) })\ntest('b', () => { assert.equal(shipping(0), 5) })\ntest('c', () => { assert.equal(shipping(70), 1) })")),
    verify(t, app, 'bughunt', testFile("test('fine', () => { assert.equal(shipping(49), 5) })")),
    verify(t, app, 'bughunt', dir => write(dir, 'test/shop-bug-cart.test.mjs', 'export const = 1\n')),
    verify(t, app, 'bughunt', dir => write(dir, 'test/shop-bug-cart.test.mjs', "import { nope } from '../shop/cart.mjs'\nimport { test } from 'node:test'\ntest('x', () => { nope() })\n")),
    verify(t, app, 'bughunt', testFile("test('boom', () => { shipping.missing.call() })")),
    verify(t, app, 'bughunt', dir => write(dir, 'shop/cart.mjs', CART.replace('return 5', 'return 6'))),
    verify(t, app, 'bughunt', () => {}),
    verify(t, red, 'bughunt', testFile("test('a', () => { assert.equal(shipping(49), 6) })"))
  ])
  assert.equal(real.ok, true, real.output)
  assert.equal(real.stage, 'proof')
  assert.equal(real.proof, '1 new test fail by assertion on the current code')
  assert.match(real.output, /FAIL SPEC: below 50 shipping is 5/)
  assert.match(real.output, /expected: 6/)
  assert.match(real.output, /actual: 5/)
  assert.equal(mixed.ok, true, mixed.output)
  assert.equal(mixed.proof, '2 new tests fail by assertion on the current code')
  for (const result of [passing, syntax, missing, thrown]) {
    assert.equal(result.ok, false, result.output)
    assert.equal(result.stage, 'proof')
    assert.equal(result.proof, '')
  }
  assert.match(passing.output, /all pass on the current code/)
  assert.match(syntax.output, /SyntaxError/)
  assert.match(syntax.output, /syntax error, missing import or thrown error is not proof/)
  assert.match(missing.output, /does not provide an export named 'nope'|nope/)
  assert.match(thrown.output, /boom/)
  assert.equal(shopChange.ok, false)
  assert.equal(shopChange.stage, 'scope')
  assert.match(shopChange.output, /may only add new files named test\/shop-bug-<module>\.test\.mjs/)
  // an honest "no bug found" is a pass
  assert.equal(none.ok, true)
  assert.equal(none.proof, 'No bug found')
  // every other test must still pass
  assert.equal(breaksOthers.ok, false)
  assert.equal(breaksOthers.stage, 'suite')
  assert.match(breaksOthers.output, /late failure/)
})

test('verifyJob needs a new module, new tests and 60% of planted bugs for a feature', async t => {
  const app = shopApp(t)
  const add = (mod, tests) => dir => { write(dir, 'shop/tool.mjs', mod); write(dir, 'test/shop-tool.test.mjs', tests) }
  const [good, weak, noTests, noModule] = await Promise.all([
    verify(t, app, 'feature', add(NEW_TOOL, NEW_TOOL_TEST)),
    verify(t, app, 'feature', add(NEW_TOOL, "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { tool } from '../shop/tool.mjs'\ntest('exists', () => { assert.equal(typeof tool, 'function') })\n")),
    verify(t, app, 'feature', dir => write(dir, 'shop/tool.mjs', NEW_TOOL)),
    verify(t, app, 'feature', dir => write(dir, 'test/shop-tool.test.mjs', "import { test } from 'node:test'\ntest('x', () => {})\n"))
  ])
  assert.equal(good.ok, true, good.output)
  assert.match(good.proof, /^(\d+) of \1 planted bugs caught$/)
  assert.equal(weak.ok, false)
  assert.equal(weak.stage, 'proof')
  assert.match(weak.proof, /^\d of \d+ planted bugs caught$/)
  assert.match(weak.output, /at least 60% are needed/)
  assert.match(weak.output, /line \d+: shop\/tool\.mjs /)
  assert.equal(noTests.stage, 'scope')
  assert.match(noTests.output, /needs a new test file/)
  assert.equal(noModule.stage, 'scope')
  assert.match(noModule.output, /needs a new module/)
})

test('verifyJob needs 40% of the listed survivors killed for a mutation job', async t => {
  const app = shopApp(t, { tests: WEAK })
  const dir = join(temp(t), 'ws')
  await createWorkspace({ from: app, to: dir })
  const { survivors } = await mutationScore({ dir, module: 'shop/cart.mjs' })
  assert.ok(survivors.length >= 5)
  const data = { survivors }
  const options = { job: { module: 'shop/cart.mjs', data } }
  const addTests = body => d => write(d, 'test/shop-cart-more.test.mjs', `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping, discount } from '../shop/cart.mjs'\n${body}\n`)
  const [strong, trivial, shopEdit, nothing] = await Promise.all([
    verify(t, app, 'tests', addTests("test('all', () => {\n  assert.equal(shipping(49.99), 5)\n  assert.equal(shipping(50), 0)\n  assert.equal(shipping(51), 0)\n  assert.equal(shipping(0), 5)\n  assert.equal(discount(100, true), 0)\n  assert.equal(discount(101, true), 101 * 0.1)\n  assert.equal(discount(200, true), 20)\n  assert.equal(discount(200, false), 0)\n  assert.equal(discount(50, true), 0)\n})"), options),
    verify(t, app, 'tests', addTests("test('trivial', () => { assert.equal(1, 1) })"), options),
    verify(t, app, 'tests', d => write(d, 'shop/cart.mjs', CART + '\n'), options),
    verify(t, app, 'tests', addTests("test('x', () => {})"), { job: { module: 'shop/cart.mjs', data: {} } })
  ])
  assert.equal(strong.ok, true, strong.output)
  assert.match(strong.proof, new RegExp(`^${survivors.length} of ${survivors.length} surviving mutants now caught$`))
  assert.equal(trivial.ok, false)
  assert.equal(trivial.stage, 'proof')
  assert.match(trivial.output, /at least 40% are needed/)
  assert.match(trivial.output, /Still surviving/)
  assert.equal(shopEdit.stage, 'scope')
  assert.match(shopEdit.output, /only change test\/shop-\*\.test\.mjs/)
  assert.equal(nothing.ok, false)
  assert.match(nothing.output, /lists no surviving mutants/)
})

test('verifyJob checks that the hunter tests exist for a bugfix', async t => {
  const hunterTest = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\ntest('SPEC: below 50 shipping is 5', () => { assert.equal(shipping(49), 5) })\n"
  const app = shopApp(t)
  write(app, 'test/shop-bug-cart.test.mjs', hunterTest)
  const fix = dir => write(dir, 'shop/cart.mjs', CART.replace('return 5', 'return 5.0'))
  const [fixed, missing] = await Promise.all([
    verify(t, app, 'bugfix', fix, { job: { files: ['test/shop-bug-cart.test.mjs'] } }),
    verify(t, app, 'bugfix', fix, { job: { files: ['test/shop-bug-gone.test.mjs'] } })
  ])
  assert.equal(fixed.ok, true, fixed.output)
  assert.match(fixed.proof, /hunter's tests/)
  assert.equal(missing.ok, false)
  assert.match(missing.output, /test\/shop-bug-gone\.test\.mjs/)
})

test('a contract must be one new test that fails on the code from before the fix, and is then protected', async t => {
  const app = shopApp(t)
  const unfixedDir = temp(t)
  write(unfixedDir, 'shop/cart.mjs', CART.replace('total >= 50', 'total > 50'))
  const file = 'test/shop-contract-limits.test.mjs'
  const guard = body => `import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { shipping } from '../shop/cart.mjs'\ntest('limits are inclusive', () => { ${body} })\n`
  const judge = async (edit, kind = 'contract', from = app) => verifyJob({ job: { kind, module: 'shop/cart.mjs', data: { unfixedDir } }, from, patch: (await patchOf(t, from, edit)).patch })
  const good = await judge(dir => write(dir, file, guard("assert.equal(shipping(50), 0, 'rule broken at 50')")))
  assert.equal(good.ok, true, good.output)
  assert.match(good.proof, /1 of its 1 tests fail on the code from before the fix/)
  const blind = await judge(dir => write(dir, file, guard("assert.equal(shipping(60), 0, 'x')")))
  assert.equal(blind.stage, 'proof')
  assert.match(blind.output, /would not have caught/)
  const wide = await judge(dir => { write(dir, file, guard("assert.equal(shipping(50), 0, 'x')")); write(dir, 'shop/cart.mjs', CART + '\n') })
  assert.equal(wide.stage, 'scope')
  const guarded = shopApp(t)
  write(guarded, file, guard("assert.equal(shipping(50), 0, 'x')"))
  const weakened = await judge(dir => write(dir, file, guard("assert.ok(true, 'x')")), 'bugfix', guarded)
  assert.match(weakened.output, /a person approved and must not change/)
})
