// One dropdown for the whole console: a button that opens a list, with full keyboard control.
// Options are { value, label, note?, icon? }. The change is announced with a bubbling "choose" event.
import { h } from './crew-view.js'

export function dropdown(doc, { id, label, value, options }) {
  const picked = options.find(option => option.value === value) ?? options[0]
  const line = option => [option.icon ?? null, h(doc, 'span', { class: 'optName', text: option.label }), option.note ? h(doc, 'span', { class: 'optNote', text: option.note }) : null]
  return h(doc, 'div', { class: 'dropdown', 'data-dropdown': id, 'data-value': picked.value },
    h(doc, 'button', { type: 'button', class: 'dropButton', id: id + '-button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-controls': id + '-list', 'aria-label': `${label}: ${picked.label}` },
      ...line(picked), h(doc, 'span', { class: 'dropArrow', 'aria-hidden': 'true' })),
    h(doc, 'ul', { class: 'dropList', id: id + '-list', role: 'listbox', tabindex: '-1', 'aria-label': label, hidden: true },
      options.map((option, i) => h(doc, 'li', { class: 'dropOption', role: 'option', id: `${id}-${i}`, 'data-value': option.value, 'aria-selected': option.value === picked.value ? 'true' : 'false' }, ...line({ ...option, icon: option.icon?.cloneNode?.(true) ?? null })))))
}

// Where the highlight goes for a key press. Letters jump to the next option that starts with them.
export function nextIndex(key, current, labels) {
  const last = labels.length - 1
  if (key === 'ArrowDown') return Math.min(last, current + 1)
  if (key === 'ArrowUp') return Math.max(0, current - 1)
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (key.length !== 1 || key === ' ') return current
  const order = labels.map((_, i) => (current + 1 + i) % labels.length)
  return order.find(i => labels[i].toLowerCase().startsWith(key.toLowerCase())) ?? current
}

export function attachDropdowns(root) {
  const parts = box => ({ button: box.querySelector('.dropButton'), menu: box.querySelector('.dropList'), options: [...box.querySelectorAll('.dropOption')] })
  const openBox = () => root.querySelector('.dropdown.is-open')
  function mark(box, index) {
    const { menu, options } = parts(box)
    options.forEach((option, i) => option.classList.toggle('is-active', i === index))
    menu.setAttribute('aria-activedescendant', options[index].id)
    options[index].scrollIntoView({ block: 'nearest' })
  }
  function close(focus = false) {
    const box = openBox()
    if (!box) return
    const { button, menu } = parts(box)
    box.classList.remove('is-open')
    menu.hidden = true
    button.setAttribute('aria-expanded', 'false')
    if (focus) button.focus()
  }
  function open(box) {
    close()
    const { button, menu, options } = parts(box)
    box.classList.add('is-open')
    menu.hidden = false
    button.setAttribute('aria-expanded', 'true')
    menu.focus({ preventScroll: true })
    mark(box, Math.max(0, options.findIndex(option => option.getAttribute('aria-selected') === 'true')))
  }
  function choose(box, option) {
    close(true)
    box.dispatchEvent(new CustomEvent('choose', { bubbles: true, detail: { id: box.dataset.dropdown, value: option.dataset.value } }))
  }
  root.addEventListener('click', event => {
    const box = event.target.closest('.dropdown')
    const option = event.target.closest('.dropOption')
    if (option) choose(box, option)
    else if (event.target.closest('.dropButton')) box.classList.contains('is-open') ? close(true) : open(box)
    else close()
  })
  root.addEventListener('keydown', event => {
    const box = event.target.closest('.dropdown')
    if (!box) return
    if (!box.classList.contains('is-open')) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); open(box) }
      return
    }
    const { options } = parts(box)
    const current = Math.max(0, options.findIndex(option => option.classList.contains('is-active')))
    if (event.key === 'Escape' || event.key === 'Tab') { event.stopPropagation(); close(event.key === 'Escape'); return }
    event.preventDefault()
    if (event.key === 'Enter' || event.key === ' ') choose(box, options[current])
    else mark(box, nextIndex(event.key, current, options.map(option => option.querySelector('.optName').textContent)))
  })
  return { isOpen: () => Boolean(openBox()), close }
}
