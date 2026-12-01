import {
  FONT,
  LINE_HEIGHT,
  contains,
  distance,
  layoutSheet,
  standardOutline,
  type Point,
  type ProjectSort,
  type ProjectSortSlip,
  type TitleBlock,
} from './projectSort'

export const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v))
type Pose = { x: number; y: number; scale: number; angle: number }
// `offset` is the grab point relative to the slip's centre, in slip units, so
// the paper stays pinned under the finger while it lifts.
export type Drag = { id: string; origin: Point; cursor: Point; offset: Point; start: number }
const LIFT_MS = 140
const ease = (v: number) => 1 - (1 - v) ** 3
const blend = (a: number, b: number, t: number) => a + (b - a) * t
function hash(s: string) {
  let value = 17
  for (const c of s) value = (Math.imul(value, 31) + c.charCodeAt(0)) | 0
  return value >>> 0
}
function bounds(points: Point[]) {
  let x = Infinity,
    y = Infinity,
    r = -Infinity,
    b = -Infinity
  for (const p of points) {
    x = Math.min(x, p[0])
    y = Math.min(y, p[1])
    r = Math.max(r, p[0])
    b = Math.max(b, p[1])
  }
  return { x, y, r, b }
}
function surface(fill: [number, number, number], variation: number) {
  const tile = document.createElement('canvas')
  tile.width = tile.height = 184
  const ctx = tile.getContext('2d')!,
    data = ctx.createImageData(tile.width, tile.height)
  let seed = 48713
  for (let i = 0; i < data.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const value = (seed / 4294967296 - 0.5) * variation
    for (let k = 0; k < 3; k++) data.data[i + k] = fill[k] + value
    data.data[i + 3] = 255
  }
  ctx.putImageData(data, 0, 0)
  return tile
}

function traced(points: Point[], seed: number): Path2D {
  const path = new Path2D()
  path.moveTo(...points[0])
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length],
      length = distance(a, b),
      steps = Math.ceil(length / 3.8)
    for (let j = 1; j < steps; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const grain = (seed / 4294967296 - 0.5) * 0.94
      path.lineTo(
        blend(a[0], b[0], j / steps) - ((b[1] - a[1]) / length) * grain,
        blend(a[1], b[1], j / steps) + ((b[0] - a[0]) / length) * grain,
      )
    }
    path.lineTo(...b)
  }
  path.closePath()
  return path
}
type Piece = {
  title: string
  outlineRef: Point[] | undefined
  block: TitleBlock
  path: Path2D
  outline: Point[]
  bounds: ReturnType<typeof bounds>
  angle: number
}
export class SortScene {
  ctx: CanvasRenderingContext2D
  w = 1
  h = 1
  dpr = 1
  pieces = new Map<string, Piece>()
  sort!: ProjectSort
  drag: Drag | null = null
  selected = ''
  private paper: CanvasPattern
  private cloth: CanvasPattern
  private frame = 0
  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d', { alpha: false })!
    this.paper = this.ctx.createPattern(surface([247, 240, 219], 8), 'repeat')!
    this.cloth = this.ctx.createPattern(surface([61, 86, 78], 15), 'repeat')!
  }
  measure = (s: string) => {
    this.ctx.font = FONT
    return this.ctx.measureText(s).width
  }
  resize(w: number, h: number) {
    if (w <= 0 || h <= 0) return
    this.w = w
    this.h = h
    const zoom = this.canvas.getBoundingClientRect().width / (w || 1)
    this.dpr = clamp((window.devicePixelRatio || 1) * zoom, 1, 3)
    this.canvas.width = Math.round(w * this.dpr)
    this.canvas.height = Math.round(h * this.dpr)
    this.render()
  }
  update(sort: ProjectSort) {
    if (this.sort?.id !== sort.id) {
      this.selected = ''
      this.drag = null
    }
    this.sort = sort
    const pieces = new Map<string, Piece>()
    for (const s of sort.slips) {
      const existing = this.pieces.get(s.id)
      if (existing && existing.title === s.title && existing.outlineRef === s.outline) {
        pieces.set(s.id, existing)
        continue
      }
      const block = layoutSheet([s], this.measure).blocks[0],
        outline = s.outline ?? standardOutline(block)
      pieces.set(s.id, {
        title: s.title,
        outlineRef: s.outline,
        block,
        path: traced(outline, hash(s.id)),
        outline,
        bounds: bounds(outline),
        angle: ((hash(s.id) % 997) / 997 - 0.5) * 0.092,
      })
    }
    this.pieces = pieces
    this.render()
  }
  private deskScale(s: ProjectSortSlip) {
    const b = this.pieces.get(s.id)!.bounds
    const count = Math.max(1, this.sort.slips.length)
    const resting = clamp(Math.sqrt((this.w * this.h) / (count * 15600)), 0.27, 0.88)
    return Math.min(resting, (this.w - 12) / (b.r - b.x), (this.h - 12) / (b.b - b.y))
  }
  private constrain(x: number, y: number, scale: number, b: Piece['bounds']): Point {
    return [
      clamp(x, 5 - b.x * scale, this.w - 5 - b.r * scale),
      clamp(y, 5 - b.y * scale, this.h - 5 - b.b * scale),
    ]
  }
  // Slips nobody has moved yet lie loosely scattered across the table.
  private scattered(s: ProjectSortSlip) {
    const n = this.sort.slips.length,
      i = this.sort.slips.indexOf(s),
      h = hash(s.id)
    const cols = clamp(Math.round(Math.sqrt((n * this.w) / this.h / 2.6)), 1, n),
      rows = Math.ceil(n / cols)
    const jx = ((h % 89) / 89 - 0.5) * 0.3,
      jy = (((h >>> 8) % 83) / 83 - 0.5) * 0.3
    return { x: ((i % cols) + 0.5 + jx) / cols, y: (Math.floor(i / cols) + 0.5 + jy) / rows }
  }
  position(s: ProjectSortSlip, now = performance.now()): Pose {
    const piece = this.pieces.get(s.id)!,
      resting = this.deskScale(s),
      d = this.drag
    if (d?.id === s.id) {
      const t = ease(clamp((now - d.start) / LIFT_MS, 0, 1))
      const scale = resting * blend(1, 1.08, t)
      const [x, y] = this.constrain(
        d.cursor[0] + d.offset[0] * scale,
        d.cursor[1] + d.offset[1] * scale,
        scale,
        piece.bounds,
      )
      return { x, y, scale, angle: piece.angle * blend(1, 0.4, t) }
    }
    const spot = s.position ?? this.scattered(s)
    const [x, y] = this.constrain(spot.x * this.w, spot.y * this.h, resting, piece.bounds)
    return { x, y, scale: resting, angle: piece.angle }
  }
  ordered() {
    return [...this.sort.slips].sort((a, b) => (a.position?.z ?? -1) - (b.position?.z ?? -1))
  }
  hit(p: Point): ProjectSortSlip | undefined {
    for (const s of this.ordered().reverse()) {
      const pose = this.position(s),
        dx = (p[0] - pose.x) / pose.scale,
        dy = (p[1] - pose.y) / pose.scale
      const c = Math.cos(pose.angle),
        v = Math.sin(pose.angle)
      if (contains(this.pieces.get(s.id)!.outline, [dx * c + dy * v, dy * c - dx * v])) return s
    }
  }
  private ink(ctx: CanvasRenderingContext2D, block: TitleBlock) {
    ctx.font = FONT
    ctx.textBaseline = 'middle'
    ctx.fillStyle = '#24272a'
    const x = -block.width / 2,
      y = -block.height / 2 + LINE_HEIGHT / 2 + 3
    block.lines.forEach((line, i) => ctx.fillText(line, x, y + i * LINE_HEIGHT))
  }
  private drawSlip(ctx: CanvasRenderingContext2D, s: ProjectSortSlip, pose: Pose, lift: number) {
    const piece = this.pieces.get(s.id)!
    ctx.save()
    ctx.translate(pose.x, pose.y)
    ctx.rotate(pose.angle)
    ctx.scale(pose.scale, pose.scale)
    ctx.shadowColor = `rgba(11,23,20,${blend(0.39, 0.48, lift)})`
    ctx.shadowOffsetY = blend(2, 9, lift)
    ctx.shadowOffsetX = blend(1, 3, lift)
    ctx.shadowBlur = blend(4, 14, lift)
    ctx.fillStyle = this.paper
    ctx.fill(piece.path)
    ctx.shadowColor = 'transparent'
    ctx.strokeStyle = 'rgba(121,111,87,.48)'
    ctx.lineWidth = 0.7
    ctx.stroke(piece.path)
    this.ink(ctx, piece.block)
    if (this.selected === s.id && this.canvas.matches(':focus-visible')) {
      ctx.strokeStyle = '#bf692d'
      ctx.lineWidth = 2 / pose.scale
      ctx.stroke(piece.path)
    }
    ctx.restore()
  }
  draw = (now: number) => {
    this.frame = 0
    if (!this.sort) return
    const ctx = this.ctx
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.fillStyle = this.cloth
    ctx.fillRect(0, 0, this.w, this.h)
    const lighting = ctx.createRadialGradient(
      this.w * 0.42,
      0,
      0,
      this.w * 0.4,
      this.h * 0.2,
      Math.max(this.w, this.h) * 0.86,
    )
    lighting.addColorStop(0, 'rgba(210,226,198,.11)')
    lighting.addColorStop(1, 'rgba(9,26,22,.26)')
    ctx.fillStyle = lighting
    ctx.fillRect(0, 0, this.w, this.h)
    for (const s of this.ordered()) {
      if (this.drag?.id !== s.id) this.drawSlip(ctx, s, this.position(s, now), 0)
    }
    const drag = this.drag && this.sort.slips.find((s) => s.id === this.drag!.id)
    if (drag) {
      const lift = ease(clamp((now - this.drag!.start) / LIFT_MS, 0, 1))
      this.drawSlip(ctx, drag, this.position(drag, now), lift)
      if (lift < 1) this.render()
    }
  }
  render() {
    if (!this.frame) this.frame = requestAnimationFrame(this.draw)
  }
  capture() {
    this.selected = ''
    this.draw(performance.now())
    const out = document.createElement('canvas')
    out.width = Math.min(400, Math.ceil(this.w))
    out.height = Math.max(1, Math.round((out.width * this.h) / this.w))
    const ctx = out.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(this.canvas, 0, 0, out.width, out.height)
    return out.toDataURL('image/jpeg', 0.76)
  }
  destroy() {
    cancelAnimationFrame(this.frame)
  }
}
