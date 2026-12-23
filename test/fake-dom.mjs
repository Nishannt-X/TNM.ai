import assert from 'node:assert/strict'

// Minimal DOM: enough to prove the view only uses createElement/textContent and never parses HTML.
export class FakeNode {
  constructor(tag, ns = null) {
    this.tagName = tag
    this.namespaceURI = ns
    this.childNodes = []
    this.attributes = {}
    this.className = ''
  }
  append(...kids) {
    for (const kid of kids) this.childNodes.push(typeof kid === 'string' ? new FakeText(kid) : kid)
  }
  setAttribute(key, value) {
    assert.equal(typeof value, 'string')
    this.attributes[key] = value
  }
  get textContent() {
    return this.childNodes.map(c => c.textContent).join('')
  }
  set textContent(value) {
    this.childNodes = [new FakeText(String(value))]
  }
  set innerHTML(_) {
    throw new Error('innerHTML is not allowed')
  }
  *walk() {
    for (const kid of this.childNodes) {
      if (kid instanceof FakeNode) {
        yield kid
        yield* kid.walk()
      }
    }
  }
  matches(selector) {
    const [base, child] = selector.split(' ')
    if (child) return false
    if (base.startsWith('#')) return this.attributes.id === base.slice(1)
    if (base.startsWith('.')) return this.className.split(' ').includes(base.slice(1))
    if (base.startsWith('[')) {
      const [key, value] = base.slice(1, -1).split('=')
      return value === undefined ? key in this.attributes : this.attributes[key] === value.replaceAll('"', '')
    }
    return this.tagName === base
  }
  querySelectorAll(selector) {
    const [first, second] = selector.split(' ')
    const found = [...this.walk()].filter(n => n.matches(first))
    return second ? found.flatMap(n => n.querySelectorAll(second)) : found
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null
  }
}
export class FakeText {
  constructor(text) {
    this.textContent = text
  }
}
export const doc = {
  createElement: tag => new FakeNode(tag),
  createElementNS: (ns, tag) => new FakeNode(tag, ns),
  createTextNode: text => new FakeText(text)
}

