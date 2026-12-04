import { isProjectOpen } from './projects'
import type { Project } from './types'

export type Point = [number, number]
export type ProjectSortSlip = {
  id: string
  title: string
  outline?: Point[]
  position?: { x: number; y: number; z: number }
}
// Free text written straight on the table, such as a heading for a group.
// The position is the top-left corner as a fraction of the table.
export type ProjectSortLabel = { id: string; text: string; position: { x: number; y: number; z: number } }
export type CutStroke = { id: string; points: Point[] }
export type ProjectSort = {
  id: string
  startedAt: string
  savedAt?: string
  slips: ProjectSortSlip[]
  labels?: ProjectSortLabel[]
  strokes: CutStroke[]
  preview?: string
}

export const PAPER_WIDTH = 570
export const FONT_SIZE = 28
export const FONT = `${FONT_SIZE}px "Sort handwriting", "Bradley Hand", cursive`
export const LINE_HEIGHT = 34
// Table text uses the app's own heading type, read from the page.
export const LABEL_FONT_SIZE = 17
export const LABEL_LINE_HEIGHT = 22
const WRITE_WIDTH = 217
export type TitleBlock = { id: string; center: Point; lines: string[]; width: number; height: number }
export type Sheet = { blocks: TitleBlock[]; height: number }
export type Measure = (s: string) => number

// Keep pen lettering at its written size. Even a single unbroken word can wrap.
function wrapTitle(title: string, measure: Measure) {
  const lines: string[] = []
  let line = ''
  for (const word of title.trim().split(/\s+/u)) {
    const joined = line ? line + ' ' + word : word
    if (measure(joined) <= WRITE_WIDTH) {
      line = joined
      continue
    }
    if (line) lines.push(line)
    line = ''
    for (const char of word) {
      if (line && measure(line + char) > WRITE_WIDTH) {
        lines.push(line)
        line = ''
      }
      line += char
    }
  }
  lines.push(line)
  return lines
}

export function layoutSheet(slips: ProjectSortSlip[], measure: Measure): Sheet {
  let y = 29
  const blocks: TitleBlock[] = []
  for (let start = 0; start < slips.length; start += 2) {
    const row = slips.slice(start, start + 2).map((slip, column): TitleBlock => {
      const lines = wrapTitle(slip.title, measure)
      const width = Math.max(8, ...lines.map(measure))
      const height = lines.length * LINE_HEIGHT
      return { id: slip.id, lines, width, height, center: [35 + column * 282 + width / 2, y + height / 2] }
    })
    blocks.push(...row)
    y += Math.max(...row.map((block) => block.height)) + 48
  }
  return { blocks, height: Math.max(710, y + 4) }
}

export function standardOutline(block: Pick<TitleBlock, 'width' | 'height'>): Point[] {
  const x = block.width / 2 + 15,
    y = block.height / 2 + 9
  return [
    [-x - 1, -y + 1],
    [x * 0.1, -y - 1],
    [x + 2, -y + 1],
    [x, y],
    [x * -0.34, y + 1.4],
    [-x, y - 1],
  ]
}

export function syncSortProjects(sort: ProjectSort, projects: Project[], measure: Measure): ProjectSort {
  if (sort.savedAt) return sort
  const open = new Map(projects.filter(isProjectOpen).map((p) => [p.id, p.name]))
  let changed = !!sort.strokes.length
  const slips: ProjectSortSlip[] = []
  for (const slip of sort.slips) {
    const title = open.get(slip.id)
    if (title === undefined) {
      changed = true
      continue
    }
    open.delete(slip.id)
    if (title === slip.title && slip.outline) {
      slips.push(slip)
      continue
    }
    changed = true
    const next = { ...slip, title }
    const b = layoutSheet([next], measure).blocks[0]
    if (slip.outline && title !== slip.title) {
      const a = layoutSheet([slip], measure).blocks[0]
      next.outline = slip.outline.map(([x, y]) => [
        (x * (b.width + 28)) / (a.width + 28),
        (y * (b.height + 18)) / (a.height + 18),
      ])
    } else next.outline ??= standardOutline(b)
    slips.push(next)
  }
  if (!changed && !open.size) return sort
  // Slips arrive already cut. The outline is still stored so older clients
  // never ask to cut them out.
  for (const [id, title] of open) {
    const slip = { id, title }
    slips.push({ ...slip, outline: standardOutline(layoutSheet([slip], measure).blocks[0]) })
  }
  return { ...sort, slips, strokes: [] }
}

export function contains(poly: Point[], [x, y]: Point): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = poly[i],
      [c, d] = poly[j]
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) inside = !inside
  }
  return inside
}

export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
