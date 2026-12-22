import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONTRACT_TEST, decideContract, openContracts, readContracts } from '../src/contracts.mjs'

const proposal = {
  title: 'Rounding happens once', rule: 'Every refund amount is rounded once, at the end', why: 'Refunds were one cent short', module: 'shop/refunds.mjs',
  testFile: 'test/shop-contract-rounding.test.mjs', testSource: 'x', proof: 'fails on the old code', run: 'n1', jobId: 'J004', bugId: 'B1'
}

function place() {
  const dir = mkdtempSync(join(tmpdir(), 'tnm-contracts-'))
  return { dir, branch: join(dir, 'branch'), clean: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a proposed contract stays out of every agent\'s memory until a person approves it, and survives a restart', async () => {
  const p = place()
  try {
    const book = openContracts({ dir: p.dir })
    const contract = await book.propose(proposal)
    assert.equal((await book.propose(proposal)).id, contract.id)
    assert.equal(book.all().length, 1)
    assert.deepEqual(await book.recall('refund rounding'), [])
    decideContract(p.dir, contract.id, 'approved')
    assert.throws(() => decideContract(p.dir, contract.id, 'rejected'), /already approved/)
    const later = openContracts({ dir: p.dir })
    assert.deepEqual((await later.sync()).map(c => c.status), ['approved'])
    assert.deepEqual(await later.sync(), [])
    assert.match((await later.recall('refund rounding'))[0], /rounded once/)
  } finally { p.clean() }
})

test('a rejected contract is forgotten', async () => {
  const p = place()
  try {
    const book = openContracts({ dir: p.dir })
    const { id } = await book.propose(proposal)
    decideContract(p.dir, id, 'rejected')
    await book.sync()
    assert.deepEqual(book.approved(), [])
    assert.deepEqual(await book.recall('refund rounding'), [])
    assert.throws(() => decideContract(p.dir, 'C9', 'approved'), /Unknown/)
    assert.throws(() => decideContract(p.dir, id, 'maybe'), /must be/)
  } finally { p.clean() }
})

test('approved contracts are added once per night, only where their module exists', async () => {
  const p = place()
  try {
    const book = openContracts({ dir: p.dir })
    const { id } = await book.propose(proposal)
    decideContract(p.dir, id, 'approved')
    await book.sync()
    mkdirSync(join(p.branch, 'shop'), { recursive: true })
    assert.deepEqual(book.missing(p.branch, 'n1'), [])
    writeFileSync(join(p.branch, 'shop/refunds.mjs'), '')
    assert.equal(book.missing(p.branch, 'n1').length, 1)
    book.mark(id, 'n1', 'abc')
    assert.deepEqual(book.missing(p.branch, 'n1'), [])
    assert.equal(book.missing(p.branch, 'n2').length, 1)
    book.mark(id, 'n2', null, 'fails on this branch')
    assert.deepEqual(book.missing(p.branch, 'n2'), [])
  } finally { p.clean() }
})

test('lessons are recalled by topic', async () => {
  const p = place()
  try {
    const book = openContracts({ dir: p.dir })
    await book.learn({ text: 'Coupon tests must check the exact moment endsAt is reached', module: 'shop/coupons.mjs' })
    assert.equal((await book.recall('coupon endsAt boundary')).length, 1)
    assert.deepEqual(readContracts(join(p.dir, 'nowhere')), [])
    assert.ok(CONTRACT_TEST.test(proposal.testFile))
    assert.ok(!CONTRACT_TEST.test('test/shop-contract-../x.test.mjs'))
  } finally { p.clean() }
})
