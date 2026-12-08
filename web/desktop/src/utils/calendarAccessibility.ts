import calendarStyles from '@fullcalendar/react/protected-styles'

// FullCalendar labels headers but hides date text and leaves its timed header empty.
// Preserve those labels and roles; supply readable text without changing geometry.
export function keepCalendarHeaderText(root: HTMLElement): () => void {
  const added = new Set<HTMLSpanElement>()
  const selector = '[role="rowheader"][aria-label], [role="columnheader"][aria-label]'
  const hasReadableText = (header: Element) => {
    const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT)
    let node: Node | null
    while ((node = walker.nextNode())) {
      if (node.textContent?.trim() && !node.parentElement?.closest('[aria-hidden="true"]')) return true
    }
    return false
  }
  const repair = (header: Element) => {
    const label = header.getAttribute('aria-label')?.trim()
    if (!label) return
    const existing = Array.from(header.children).find(child => added.has(child as HTMLSpanElement))
    if (existing) {
      if (existing.textContent !== label) existing.textContent = label
    } else if (!hasReadableText(header)) {
      const text = document.createElement('span')
      text.className = 'sr-only'
      text.textContent = label
      added.add(text)
      header.append(text)
    }
  }
  const scan = (element: Element) => {
    if (element.matches(selector)) repair(element)
    element.querySelectorAll(selector).forEach(repair)
  }
  scan(root)
  const observer = new MutationObserver(records => {
    for (const text of added) if (!root.contains(text)) added.delete(text)
    for (const record of records) {
      if (record.target instanceof Element && record.target.matches(selector)) repair(record.target)
      for (const node of record.addedNodes) if (node instanceof Element) scan(node)
    }
  })
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label'] })
  return () => {
    observer.disconnect()
    for (const text of added) text.remove()
    added.clear()
  }
}

/** FullCalendar's own scrollports need a tab stop when their content overflows. */
export function keepCalendarScrollAccessible(root: HTMLElement): () => void {
  const selector = '.' + calendarStyles.internalScroller
  const overflow = (element: HTMLElement) =>
    (/^(auto|scroll)$/.test(element.style.overflowY) && element.scrollHeight > element.clientHeight + 1)
    || (/^(auto|scroll)$/.test(element.style.overflowX) && element.scrollWidth > element.clientWidth + 1)
  const owned = new Map<HTMLElement, { target: HTMLElement; tabIndex: string | null }>()
  const observed = new Set<HTMLElement>()
  const restore = (element: HTMLElement) => {
    const original = owned.get(element)
    if (!original) return
    if (original.tabIndex === null) original.target.removeAttribute('tabindex')
    else original.target.setAttribute('tabindex', original.tabIndex)
    original.target.removeAttribute('data-calendar-scroll-focus')
    element.removeAttribute('data-calendar-scroll')
    owned.delete(element)
  }
  const makeFocusable = (element: HTMLElement) => {
    const current = owned.get(element)
    if (current && element.contains(current.target)) return
    if (current) restore(element)
    // Focus an existing grid member. The scroll wrapper itself isn't a valid grid member.
    const target = element.querySelector<HTMLElement>('[role="rowheader"]')
      ?? element.querySelector<HTMLElement>('[role="gridcell"]:not([aria-disabled="true"]), [role="cell"], tr')
    if (!target || target.tabIndex >= 0) return
    owned.set(element, { target, tabIndex: target.getAttribute('tabindex') })
    target.setAttribute('tabindex', '0')
    target.setAttribute('data-calendar-scroll-focus', '')
    element.setAttribute('data-calendar-scroll', '')
  }
  let pending = 0
  const refresh = () => {
    pending = 0
    const scrollers = new Set(root.querySelectorAll<HTMLElement>(selector))
    for (const element of observed) {
      if (!scrollers.has(element)) {
        observer.unobserve(element)
        observed.delete(element)
        restore(element)
      }
    }
    for (const element of scrollers) {
      if (!observed.has(element)) {
        observed.add(element)
        observer.observe(element)
      }
      // Leave the currently focused scrollport in the order until focus moves.
      if (overflow(element)) makeFocusable(element)
      else if (root.ownerDocument.activeElement !== owned.get(element)?.target) restore(element)
    }
  }
  const schedule = () => { if (!pending) pending = requestAnimationFrame(refresh) }
  const observer = new ResizeObserver(schedule)
  observer.observe(root)
  const changes = new MutationObserver(schedule)
  changes.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] })
  root.addEventListener('focusout', schedule)
  refresh()
  return () => {
    cancelAnimationFrame(pending)
    observer.disconnect()
    changes.disconnect()
    root.removeEventListener('focusout', schedule)
    for (const element of owned.keys()) restore(element)
  }
}
