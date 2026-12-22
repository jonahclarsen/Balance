export const tau = 2 * Math.PI
export const cream = '#fff4db'
export const ink = '#182237'

export function ease(t: number, start: number, end: number) {
  const u = Math.min(1, Math.max(0, (t - start) / (end - start)))
  return u * u * (3 - 2 * u)
}

export function brushes(ctx: CanvasRenderingContext2D) {
  ctx.lineJoin = ctx.lineCap = 'round'
  function paint(shape: Path2D, fill: string, stroke = '', width = 3) {
    if (fill) {
      ctx.fillStyle = fill
      ctx.fill(shape)
    }
    if (stroke) {
      ctx.strokeStyle = stroke
      ctx.lineWidth = width
      ctx.stroke(shape)
    }
  }
  function oval(x: number, y: number, rx: number, ry: number, fill: string, stroke = '', width = 3) {
    const shape = new Path2D()
    shape.ellipse(x, y, rx, ry, 0, 0, tau)
    paint(shape, fill, stroke, width)
  }
  function box(x: number, y: number, w: number, h: number, radius: number, fill: string, stroke = '', width = 3) {
    const shape = new Path2D()
    shape.roundRect(x, y, w, h, radius)
    paint(shape, fill, stroke, width)
  }
  function path(d: string, fill: string, stroke = '', width = 3) {
    paint(new Path2D(d), fill, stroke, width)
  }
  function line(d: string, stroke: string, width = 3) {
    path(d, '', stroke, width)
  }
  function at(x: number, y: number, angle: number, draw: () => void, scale = 1) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle)
    ctx.scale(scale, scale)
    draw()
    ctx.restore()
  }
  function star(x: number, y: number, r: number, color: string) {
    at(x, y, 0, () => path('M0 -1 Q.1 -.1 .8 0 Q.1 .1 0 1 Q-.1 .1 -.8 0 Q-.1 -.1 0 -1', color), r)
  }
  return { ctx, oval, box, path, line, at, star }
}

export type Brushes = ReturnType<typeof brushes>
export type Palette = readonly [string, string, string]
export type Scene = (art: Brushes, palette: Palette, t: number) => void

export function sky({ star }: Brushes, t: number) {
  for (let i = 0; i < 28; i++)
    star(((i * 137) % 390) - 190, ((i * 53) % 339) - 170, 4 + 2 * Math.sin(i + t * 18), cream)
}
