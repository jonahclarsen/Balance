import { getContext, setContext, tick } from 'svelte'
import { get, writable } from 'svelte/store'
import { collapsedPlanItemIds } from './collapsedPlanItems'
import type { Id, PlanItem } from './types'

// Long idea lists mount only the rows near the viewport. Every other row is a
// placeholder of about its height, so the scroll bar and positions still work.
// Lists nest: an idea's subtasks are windowed like the ideas themselves.

const CONTEXT = Symbol('item-windowing')
const OVERSCAN = 420
// Lists shorter than this mount whole.
const WHOLE_LIST_HEIGHT = 2500
const MIN_ROW_HEIGHT = 42
const ROW_PADDING = 19
const LINE_HEIGHT = 19
const CHARACTER_WIDTH = 8
// Checkbox, handles and padding beside a row's text.
const ROW_CHROME_WIDTH = 85

const rowSelector = '[data-item-window-row]'
const listSelector = '[data-item-window]'

export type ItemWindowList = {
  element: HTMLElement
  nested: boolean
  items: () => PlanItem[]
  range: () => readonly [start: number, end: number]
  setRange: (start: number, end: number) => void
}

export type ItemWindowing = ReturnType<typeof createItemWindowing>

// Rows below the calling component window their lists until it is destroyed.
export function provideItemWindowing(): ItemWindowing {
  return setContext(CONTEXT, createItemWindowing())
}

export function itemWindowing(): ItemWindowing | undefined {
  return getContext<ItemWindowing | undefined>(CONTEXT)
}

function createItemWindowing() {
  // Find in current view searches and highlights live DOM ranges.
  const renderAll = writable(false)
  // Rows that stay mounted off screen, with their neighbours: the one being
  // edited, the one being pressed or dragged, and the one a link or key targets.
  const keptIds = writable<ReadonlySet<Id>>(new Set())
  let focusedPath: Id[] = []
  let pressedPath: Id[] = []
  let includedPath: Id[] = []

  const lists = new Map<HTMLElement, ItemWindowList>()
  const measuredHeights = new Map<Id, { item: PlanItem; height: number }>()
  let estimates = new WeakMap<PlanItem, number>()
  let width = 900
  let frame: number | undefined
  // A list first paints only the rows on screen; those around them follow in
  // the next frame, so opening a list doesn't wait for rows nobody sees yet.
  let overscan = 0

  function keepRows() {
    keptIds.set(new Set([...focusedPath, ...pressedPath, ...includedPath]))
  }

  // The ids of the row holding the target and every row around it.
  function pathAt(target: EventTarget | null): Id[] {
    const path: Id[] = []
    let row = target instanceof Element ? target.closest<HTMLElement>(rowSelector) : null
    for (; row; row = row.parentElement?.closest<HTMLElement>(rowSelector) ?? null) path.push(row.dataset.itemWindowRow!)
    return path
  }

  function trackFocus(event: FocusEvent) {
    const path = pathAt(event.type === 'focusin' ? event.target : event.relatedTarget)
    if (path.length === 0 && focusedPath.length === 0) return
    focusedPath = path
    keepRows()
  }

  function trackPress(event: PointerEvent) {
    if (event.button !== 0) return
    pressedPath = pathAt(event.target)
    if (pressedPath.length) keepRows()
  }

  function releasePress() {
    if (pressedPath.length === 0) return
    pressedPath = []
    keepRows()
  }

  function estimatedHeight(item: PlanItem): number {
    const known = estimates.get(item)
    if (known !== undefined) return known
    const lineLength = Math.max(20, (width - ROW_CHROME_WIDTH) / CHARACTER_WIDTH)
    let lines = 0
    for (const line of item.text.split('\n')) lines += Math.max(1, Math.ceil(line.length / lineLength))
    let height = Math.max(MIN_ROW_HEIGHT, ROW_PADDING + lines * LINE_HEIGHT)
    if (!get(collapsedPlanItemIds).has(item.id)) for (const child of item.children) height += heightOf(child)
    estimates.set(item, height)
    return height
  }

  function heightOf(item: PlanItem): number {
    const measured = measuredHeights.get(item.id)
    return measured?.item === item ? measured.height : estimatedHeight(item)
  }

  function isLong(items: PlanItem[]): boolean {
    let height = 0
    return items.some((item) => (height += heightOf(item)) > WHOLE_LIST_HEIGHT)
  }

  // How many rows to mount before the list has a position to measure.
  function initialEnd(items: PlanItem[]): number {
    let height = 0
    const index = items.findIndex((item) => (height += heightOf(item)) > window.innerHeight)
    return index === -1 ? items.length : index + 1
  }

  function measureRows({ element, items }: ItemWindowList, first: number, last: number) {
    const rows = element.children
    const current = items()
    for (let index = first; index < Math.min(last, rows.length, current.length); index += 1) {
      const row = rows[index] as HTMLElement
      const item = current[index]!
      if (!row.firstElementChild || row.dataset.itemWindowRow !== item.id) continue
      measuredHeights.set(item.id, { item, height: row.getBoundingClientRect().height / (row.currentCSSZoom || 1) })
    }
  }

  // Rows are laid out in list order, so search their positions instead of
  // observing each one or laying out thousands of editors.
  function lowerBound(rows: HTMLCollection, y: number, edge: 'top' | 'bottom') {
    let low = 0
    let high = rows.length
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (rows[middle]!.getBoundingClientRect()[edge] < y) low = middle + 1
      else high = middle
    }
    return low
  }

  // The innermost row crossing the top of the viewport.
  function rowAtTop(root: HTMLElement, top: number): Element | undefined {
    let anchor: Element | undefined
    for (let list: HTMLElement | null = root; list && list.getBoundingClientRect().top <= top;) {
      const row: Element | undefined = list.children[lowerBound(list.children, top, 'bottom')]
      if (!row) break
      anchor = row
      list = row.querySelector<HTMLElement>(listSelector)
    }
    return anchor ?? root.children[0]
  }

  function scrollingAncestor(element: HTMLElement): HTMLElement | null {
    for (let current = element.parentElement; current && current !== document.body; current = current.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(current).overflowY)) return current
    }
    return null
  }

  function schedule() {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      void update()
      if (overscan === OVERSCAN) return
      overscan = OVERSCAN
      schedule()
    })
  }

  async function update() {
    const root = [...lists.values()].find((list) => !list.nested)?.element
    if (!root?.isConnected) return
    const container = scrollingAncestor(root)
    const scroller = container ?? document.scrollingElement
    if (!scroller) return
    const viewport = container?.getBoundingClientRect() ?? null
    const top = viewport?.top ?? 0
    const bottom = viewport?.bottom ?? window.innerHeight

    const changes: (() => void)[] = []
    for (const list of lists.values()) {
      const rows = list.element.children
      const [start, end] = list.range()
      const nextStart = lowerBound(rows, top - overscan, 'bottom')
      const nextEnd = lowerBound(rows, bottom + overscan, 'top')
      if (start === nextStart && end === nextEnd) continue
      // The first pass only fills gaps; the next one settles the range.
      if (overscan === 0 && start <= nextStart && end >= nextEnd) continue
      measureRows(list, start, end)
      changes.push(() => list.setRange(nextStart, nextEnd))
    }
    if (changes.length === 0) return

    const atEnd = scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
    const anchor = rowAtTop(root, top)
    const anchorTop = anchor?.getBoundingClientRect().top
    for (const change of changes) change()
    if (get(renderAll)) return

    await tick()
    // Mounting wrapped or nested rows changes the estimated list height. Keep
    // the viewport stable, even in WebKit and at the very end.
    if (atEnd) scroller.scrollTop = scroller.scrollHeight
    else if (anchor?.isConnected && anchorTop !== undefined) {
      const shift = anchor.getBoundingClientRect().top - anchorTop
      if (shift) scroller.scrollTop += shift / (anchor.currentCSSZoom || 1)
    }
  }

  const resizeObserver = new ResizeObserver((entries) => {
    const root = entries.find((entry) => !lists.get(entry.target as HTMLElement)?.nested)
    if (root && Math.abs(root.contentRect.width - width) > 1) {
      width = root.contentRect.width
      estimates = new WeakMap()
      measuredHeights.clear()
    }
    schedule()
  })
  const stopCollapses = collapsedPlanItemIds.subscribe(() => { estimates = new WeakMap() })

  document.addEventListener('scroll', schedule, { capture: true, passive: true })
  document.addEventListener('focusin', trackFocus)
  document.addEventListener('focusout', trackFocus)
  document.addEventListener('pointerdown', trackPress, true)
  window.addEventListener('resize', schedule)
  window.addEventListener('pointerup', releasePress)
  window.addEventListener('pointercancel', releasePress)

  return {
    renderAll,
    keptIds,
    heightOf,
    isLong,
    initialEnd,
    register(list: ItemWindowList) {
      lists.set(list.element, list)
      if (!list.nested) overscan = 0
      resizeObserver.observe(list.element)
      schedule()
      return () => {
        lists.delete(list.element)
        resizeObserver.unobserve(list.element)
      }
    },
    // Leaving find keeps its result in view as the rows before it become
    // placeholders, so those need their real heights.
    setRenderAll(all: boolean) {
      if (get(renderAll) === all) return
      if (!all) for (const list of lists.values()) measureRows(list, 0, list.element.children.length)
      renderAll.set(all)
      if (!all) void update()
    },
    // Programmatic focus and links can target a row that isn't mounted. Takes
    // the row's id and the ids of the rows around it.
    async include(path: Id[]) {
      includedPath = path
      keepRows()
      await tick()
    },
    destroy() {
      if (frame !== undefined) cancelAnimationFrame(frame)
      stopCollapses()
      resizeObserver.disconnect()
      document.removeEventListener('scroll', schedule, { capture: true })
      document.removeEventListener('focusin', trackFocus)
      document.removeEventListener('focusout', trackFocus)
      document.removeEventListener('pointerdown', trackPress, true)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('pointerup', releasePress)
      window.removeEventListener('pointercancel', releasePress)
    },
  }
}
