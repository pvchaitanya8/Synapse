import { ArrowUpRight, CalendarDays, ChevronRight, FileText, Settings } from './ui/icons'
import type { CollectionRecord, PropertyDefinition } from '../platform/databank'
import { civilDate, groupDatabankRecords, type CalendarMonth } from '../utils/databankProperties'

type RecordProps = {
  rows: CollectionRecord[]
  onOpen: (id: string) => void
  onEdit: (row: CollectionRecord, trigger: HTMLElement) => void
}
function RecordCard({ row, onOpen, onEdit }: Omit<RecordProps, 'rows'> & { row: CollectionRecord }) {
  return <li className="databank-view-card">
    <button type="button" className="databank-record-link" title={row.title} onClick={() => onOpen(row.id)}>
      <FileText size={15} /><span>{row.title}</span><ArrowUpRight size={13} />
    </button>
    <button type="button" aria-label={'Edit properties for ' + row.title} onClick={event => onEdit(row, event.currentTarget)}><Settings size={15} /></button>
    {Object.values(row.computed ?? {}).some(reading => reading.partial) && <small>Partial result — accessible records only</small>}
  </li>
}

export function DatabankBoard({ rows, property, onOpen, onEdit }: RecordProps & { property: PropertyDefinition }) {
  return <div className="databank-board" aria-label="Board groups">
    {groupDatabankRecords(rows, property).map(group => <section className="databank-board-group" key={group.id} aria-label={group.label}>
      <header><h3>{group.label}</h3><span aria-label={'Records loaded: ' + group.records.length}>{group.records.length}</span></header>
      <ul>{group.records.map(row => <RecordCard key={row.id} row={row} onOpen={onOpen} onEdit={onEdit} />)}</ul>
    </section>)}
  </div>
}

export function DatabankCalendar({ rows, property, month, onMonth, onOpen, onEdit }: RecordProps & {
  property: PropertyDefinition
  month: CalendarMonth
  onMonth: (month: CalendarMonth) => void
}) {
  const first = new Date(month.year, month.month, 1)
  const last = new Date(month.year, month.month + 1, 0)
  const start = (first.getDay() + 6) % 7
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(first)
  const byDay = new Map<string, CollectionRecord[]>()
  for (const row of rows) {
    const date = row.values[property.id]
    if (typeof date !== 'string') continue
    const day = byDay.get(date) ?? []
    day.push(row)
    byDay.set(date, day)
  }
  const cells = Array.from({ length: Math.ceil((start + last.getDate()) / 7) * 7 }, (_, index) => {
    const day = index - start + 1
    if (day < 1 || day > last.getDate()) return null
    const date = new Date(month.year, month.month, day)
    return { day, iso: civilDate(date), label: new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(date) }
  })
  function step(amount: number) {
    const next = new Date(month.year, month.month + amount, 1)
    onMonth({ year: next.getFullYear(), month: next.getMonth() })
  }
  return <div className="databank-calendar">
    <header><CalendarDays size={18} /><h3>{monthLabel}</h3>
      <button type="button" aria-label="Previous month" onClick={() => step(-1)}><ChevronRight size={16} className="databank-previous" /></button>
      <button type="button" aria-label="Next month" onClick={() => step(1)}><ChevronRight size={16} /></button>
    </header>
    <div className="databank-calendar-days" aria-hidden="true">
      {Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(2024, 0, index + 1)))
        .map((name, index) => <span key={index}>{name}</span>)}
    </div>
    <div className="databank-calendar-grid">
      {cells.map((cell, index) => cell
        ? <section key={cell.iso} aria-label={cell.label}><time dateTime={cell.iso}>{cell.day}</time>
          <ul>{(byDay.get(cell.iso) ?? []).map(row => <RecordCard key={row.id} row={row} onOpen={onOpen} onEdit={onEdit} />)}</ul></section>
        : <div key={'empty-' + index} aria-hidden="true" />)}
    </div>
  </div>
}
