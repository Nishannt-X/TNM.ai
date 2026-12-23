import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FakeNode } from './fake-dom.mjs'
import { attachDropdowns, dropdown } from '../src/ui/dropdown.js'

// The fake DOM plus the little that behaviour needs: parents, classes, focus and events that reach the root.
class LiveNode extends FakeNode {
  append(...kids) {
    super.append(...kids)
    for (const kid of this.childNodes) kid.parent = this
  }
  get classList() {
    const names = () => new Set(this.className.split(' ').filter(Boolean))
    const set = (name, on) => { const all = names(); on ? all.add(name) : all.delete(name); this.className = [...all].join(' ') }
    return { contains: name => names().has(name), add: name => set(name, true), remove: name => set(name, false), toggle: set }
  }
  get dataset() {
    return { dropdown: this.attributes['data-dropdown'], value: this.attributes['data-value'] }
  }
  get id() { return this.attributes.id }
  getAttribute(name) { return this.attributes[name] ?? null }
  matches(selector) {
    return selector.startsWith('.') ? selector.slice(1).split('.').every(name => this.classList.contains(name)) : super.matches(selector)
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null }
  focus() { this.root().focused = this }
  scrollIntoView() {}
  root() { return this.parent ? this.parent.root() : this }
  addEventListener(type, run) { (this.listeners ??= {})[type] = [...(this.listeners?.[type] ?? []), run] }
  dispatchEvent(event) { for (const run of this.root().listeners?.[event.type] ?? []) run(event) }
}
const doc = { createElement: tag => new LiveNode(tag), createElementNS: (ns, tag) => new LiveNode(tag, ns) }

function setup() {
  const root = new LiveNode('body')
  const make = id => dropdown(doc, { id, label: 'Agent', value: 'builder', options: ['Scout', 'Builder', 'Bug Hunter'].map(label => ({ value: label.toLowerCase(), label })) })
  const box = make('one')
  const other = make('two')
  const outside = new LiveNode('p')
  root.append(box, other, outside)
  for (const item of [box, other]) item.querySelector('.dropList').hidden = true
  const chosen = []
  root.addEventListener('choose', event => chosen.push(event.detail))
  const menus = attachDropdowns(root)
  const send = (type, target, extra = {}) => {
    const event = { type, target, prevented: false, preventDefault() { this.prevented = true }, stopPropagation() {}, ...extra }
    root.dispatchEvent(event)
    return event
  }
  return { root, box, other, outside, chosen, menus, click: target => send('click', target), key: (key, target = box.querySelector('.dropList')) => send('keydown', target, { key }), active: () => box.querySelector('.is-active')?.dataset.value }
}

test('a click opens the list at the current choice, and a click on an option chooses it', () => {
  const t = setup()
  const button = t.box.querySelector('.dropButton')
  t.click(button)
  assert.equal(t.menus.isOpen(), true)
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.equal(t.box.querySelector('.dropList').hidden, false)
  assert.equal(t.active(), 'builder')
  t.click(t.box.querySelectorAll('.dropOption')[2].querySelector('.optName'))
  assert.deepEqual(t.chosen, [{ id: 'one', value: 'bug hunter' }])
  assert.equal(t.menus.isOpen(), false)
  assert.equal(t.root.focused, button)
})

test('only one list is open at a time, and a click elsewhere closes it', () => {
  const t = setup()
  t.click(t.box.querySelector('.dropButton'))
  t.click(t.other.querySelector('.dropButton'))
  assert.equal(t.box.classList.contains('is-open'), false)
  assert.equal(t.other.classList.contains('is-open'), true)
  t.click(t.other.querySelector('.dropButton'))
  assert.equal(t.menus.isOpen(), false)
  t.click(t.box.querySelector('.dropButton'))
  t.click(t.outside)
  assert.equal(t.menus.isOpen(), false)
})

test('the keyboard opens, moves, chooses and leaves', () => {
  const t = setup()
  const button = t.box.querySelector('.dropButton')
  assert.equal(t.key('x', t.outside).prevented, false)
  assert.equal(t.key('Enter', button).prevented, false)
  assert.equal(t.key('ArrowDown', button).prevented, true)
  t.key('ArrowDown')
  assert.equal(t.active(), 'bug hunter')
  assert.equal(t.box.querySelector('.dropList').getAttribute('aria-activedescendant'), 'one-2')
  t.key('Home')
  t.key('Enter')
  assert.deepEqual(t.chosen, [{ id: 'one', value: 'scout' }])
  t.key('ArrowUp', button)
  t.key('Escape')
  assert.equal(t.root.focused, button)
  t.key('ArrowUp', button)
  t.root.focused = null
  t.key('Tab')
  assert.deepEqual([t.menus.isOpen(), t.root.focused, t.chosen.length], [false, null, 1])
})
