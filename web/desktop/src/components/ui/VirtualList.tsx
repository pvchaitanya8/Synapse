import { useCallback, useLayoutEffect, useState, type ReactNode } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'

type ListItem = { id: string }
type ListProps<T extends ListItem> = {
  items: T[]
  label: string
  scrollElement: HTMLElement | null
  pinnedIds?: (string | null)[]
  renderItem: (item: T) => ReactNode
}

export default function VirtualList<T extends ListItem>(props: ListProps<T>) {
  if (props.items.length <= 100) {
    return <div role="list" aria-label={props.label} className="space-y-2">
      {props.items.map(item => <div role="listitem" key={item.id}>{props.renderItem(item)}</div>)}
    </div>
  }
  return <WindowedList {...props} />
}

function WindowedList<T extends ListItem>({ items, label, scrollElement, pinnedIds = [], renderItem }: ListProps<T>) {
  'use no memo'
  const [container, setContainer] = useState<HTMLDivElement | null>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const getItemKey = useCallback((index: number) => items[index].id, [items])
  const pinnedIndexes = items.flatMap((item, index) => item.id === focusedId || pinnedIds.includes(item.id) ? [index] : [])
  const virtualizer = useVirtualizer<HTMLElement, HTMLDivElement>({
    count: items.length,
    getScrollElement: () => scrollElement,
    getItemKey,
    estimateSize: () => 120,
    overscan: 6,
    gap: 8,
    scrollMargin,
    rangeExtractor: range => [...new Set([...defaultRangeExtractor(range), ...pinnedIndexes])].sort((a, b) => a - b),
  })

  useLayoutEffect(() => {
    if (!container || !scrollElement) return
    const measureOffset = () => {
      const offset = container.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top
        - scrollElement.clientTop + scrollElement.scrollTop
      setScrollMargin(previous => Math.abs(previous - offset) < .5 ? previous : offset)
    }
    measureOffset()
    const observer = new ResizeObserver(measureOffset)
    const observeChildren = () => {
      observer.disconnect()
      observer.observe(scrollElement)
      for (const child of scrollElement.children) observer.observe(child)
      measureOffset()
    }
    observeChildren()
    const mutations = new MutationObserver(observeChildren)
    mutations.observe(scrollElement, { childList: true })
    return () => { observer.disconnect(); mutations.disconnect() }
  }, [container, scrollElement, items])

  return <div ref={setContainer} role="list" aria-label={label} data-windowed="true"
    style={{ height: virtualizer.getTotalSize(), position: 'relative', overflowAnchor: 'none' }}
    onFocusCapture={event => {
      const row = event.target.closest<HTMLElement>('[data-virtual-id]')
      if (row) setFocusedId(row.dataset.virtualId ?? null)
    }}>
    {virtualizer.getVirtualItems().map(row => <div key={row.key} ref={virtualizer.measureElement}
      data-index={row.index} data-virtual-id={items[row.index].id} role="listitem"
      aria-posinset={row.index + 1} aria-setsize={items.length}
      style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${row.start - scrollMargin}px)` }}>
      {renderItem(items[row.index])}
    </div>)}
  </div>
}
