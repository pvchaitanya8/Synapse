import calendarStyles from '@fullcalendar/react/protected-styles'
import { afterEach, expect, it, vi } from 'vitest'
import { keepCalendarHeaderText, keepCalendarScrollAccessible } from './calendarAccessibility'

afterEach(() => { document.body.replaceChildren() })

it('adds readable text only to an empty labeled row header', () => {
  const root = document.createElement('div')
  root.innerHTML = '<div role="rowheader" aria-label="Timed"></div><div role="rowheader" aria-label="All day">All day</div><div role="rowheader"></div>'
  document.body.append(root)
  const stop = keepCalendarHeaderText(root)
  expect(root.children[0].textContent).toBe('Timed')
  expect(root.children[0].querySelector('.sr-only')).not.toBeNull()
  expect(root.children[1].innerHTML).toBe('All day')
  expect(root.children[2].innerHTML).toBe('')
  stop()
  expect(root.children[0].innerHTML).toBe('')
})

it('repairs replaced headers and updates localized labels without duplicating text', async () => {
  const root = document.createElement('div')
  const stop = keepCalendarHeaderText(root)
  root.innerHTML = '<div role="rowheader" aria-label="Timed"></div>'
  await new Promise<void>(resolve => queueMicrotask(resolve))
  const header = root.children[0]
  expect(header.textContent).toBe('Timed')
  header.setAttribute('aria-label', 'Scheduled times')
  await new Promise<void>(resolve => queueMicrotask(resolve))
  expect(header.textContent).toBe('Scheduled times')
  expect(header.children).toHaveLength(1)
  header.replaceChildren()
  await new Promise<void>(resolve => queueMicrotask(resolve))
  expect(header.textContent).toBe('Scheduled times')
  stop()
})

it('provides date-header text outside the hidden presentation wrapper only when needed', () => {
  const root = document.createElement('div')
  root.innerHTML = '<div role="columnheader" aria-label="January 3"><span aria-hidden="true">Thursday</span></div><div role="columnheader" aria-label="Friday">Friday</div>'
  const stop = keepCalendarHeaderText(root)
  expect(root.children[0].querySelector('.sr-only')?.textContent).toBe('January 3')
  expect(root.children[0].querySelector('[aria-hidden="true"]')?.textContent).toBe('Thursday')
  expect(root.children[1].querySelector('.sr-only')).toBeNull()
  stop()
})

it('disconnects when the view unmounts and leaves existing header content intact', async () => {
  const root = document.createElement('div')
  const stop = keepCalendarHeaderText(root)
  stop()
  root.innerHTML = '<div role="rowheader" aria-label="Timed"></div>'
  await new Promise<void>(resolve => queueMicrotask(resolve))
  expect(root.children[0].textContent).toBe('')
})

it('makes only overflowing calendar scrollports focusable and restores original attributes', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  const root = document.createElement('div')
  document.body.append(root)
  const makeScroller = (height: number) => {
    const element = document.createElement('div')
    element.className = calendarStyles.internalScroller
    element.style.overflowY = 'auto'
    Object.defineProperties(element, { clientHeight: { value: 100 }, scrollHeight: { value: height } })
    const cell = document.createElement('div')
    cell.setAttribute('role', 'rowheader')
    element.append(cell)
    return { element, cell }
  }
  const header = makeScroller(100)
  const grid = makeScroller(240)
  grid.cell.setAttribute('tabindex', '-1')
  root.append(header.element, grid.element)
  const stop = keepCalendarScrollAccessible(root)
  try {
    expect(header.cell).not.toHaveAttribute('tabindex')
    expect(grid.element).not.toHaveAttribute('tabindex')
    expect(grid.element).toHaveAttribute('data-calendar-scroll')
    expect(grid.cell).toHaveAttribute('tabindex', '0')
    expect(grid.cell).toHaveAttribute('role', 'rowheader')
    const replacement = makeScroller(300)
    grid.element.replaceWith(replacement.element)
    await new Promise<void>(resolve => queueMicrotask(() => requestAnimationFrame(() => resolve())))
    expect(grid.cell).toHaveAttribute('tabindex', '-1')
    expect(replacement.cell).toHaveAttribute('tabindex', '0')
    expect(replacement.element).toHaveAttribute('data-calendar-scroll')
    stop()
    expect(replacement.cell).not.toHaveAttribute('tabindex')
    expect(replacement.cell).not.toHaveAttribute('data-calendar-scroll-focus')
    expect(replacement.element).not.toHaveAttribute('data-calendar-scroll')
  } finally {
    stop()
    vi.unstubAllGlobals()
  }
})
