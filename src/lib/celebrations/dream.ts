import { step } from './characters'
import { cream, ease, ink, sky, tau, type Brushes, type Scene } from './art'

type Point = readonly [number, number]

const { sin, cos, abs, min, max, hypot, PI } = Math
const mix = (a: number, b: number, u: number) => a + (b - a) * u
const run = (t: number, start: number, end: number) => min(1, max(0, (t - start) / (end - start)))

// Overshoots a little before settling on 1.
function pop(t: number, start: number, end: number) {
  const u = run(t, start, end) - 1
  return 1 + 2.7 * u ** 3 + 1.7 * u ** 2
}

function polygon(points: readonly Point[]) {
  return `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`
}

function circle(x: number, y: number, r: number): Point[] {
  return Array.from({ length: 64 }, (_, i) => [x + r * cos((i * tau) / 64), y + r * sin((i * tau) / 64)])
}

const sardines: Scene = ({ ctx, at, box, oval, path, line }, [, red, blue], t) => {
  const open = ease(t, 0.13, 0.38) - ease(t, 0.67, 0.78)
  const roll = -88 + 172 * open
  const r = 9 + 8 * open
  at(
    -7,
    -2,
    -0.06,
    () => {
      box(-158, -106, 316, 222, 54, '#a9bcc6', ink, 5)
      box(-140, -89, 280, 188, 40, '#2f4b5a', ink)
      if (open > 0) for (let i = 0; i < 4; i++) {
        const awake = ease(t, 0.46 + 0.025 * i, 0.49 + 0.025 * i)
        at(-96 + 64 * i, 2 * sin(t * 22 + i), 0, () => {
          box(-28, -79, 56, 46, 13, cream, ink)
          path('M0 72 L-19 93 Q0 85 19 93Z', '#8fb3c4', ink)
          path('M0 -73 Q26 -68 26 -24 V60 H-26 V-24 Q-26 -68 0 -73', '#b5d2de', ink)
          line('M-8 -61 Q0 -65 8 -61', '#7fa5b8')
          for (const x of [-11, 11]) {
            if (awake) {
              oval(x, -35, 8, 8 * awake, cream, ink, 2)
              oval(x + 1, -34, 3, 3 * awake, ink)
              line(`M${x * 1.8} ${-49} L${x * 0.5} -43`, ink)
            } else line(`M${x - 6} -35 q6 6 12 0`, ink)
          }
          line(awake ? 'M-6 -16 Q0 -21 6 -16' : 'M-4 -18 Q0 -14 4 -18', ink)
        })
      }
      const breath = 3 * sin(t * 22)
      box(-134, -4 - breath, 268, 82 + breath, 14, blue, ink)
      for (let i = 0; i < 6; i++) box(-116 + i * 42, 16, 21, 60, 2, '#ffffff2e')
      box(-134, -6 - breath, 268, 20, 9, cream, ink)
      ctx.save()
      ctx.beginPath()
      ctx.rect(-160, roll, 320, 220)
      ctx.clip()
      box(-140, -89, 280, 188, 40, red, ink)
      box(-126, -75, 252, 160, 29, '', cream, 3)
      ctx.fillStyle = cream
      ctx.font = '900 38px system-ui'
      ctx.textAlign = 'center'
      ctx.fillText('SARDINES', 0, -8, 224)
      path('M-62 38 Q-6 -2 48 38 L74 20 V56 L48 38 Q-6 78 -62 38', cream)
      oval(-36, 34, 4, 4, red)
      ctx.restore()
      const turn = open * 14
      line(`M140 ${roll} h26`, ink, 9)
      oval(174, roll, 5 + 9 * abs(cos(turn)), 17, '#dbe6ea', ink, 5)
      box(-147, roll - r, 294, 2 * r, r, '#dbe6ea', ink)
      line(`M-130 ${roll + r * 0.6 * sin(turn)} H130`, '#8ea6b2')
    },
    0.94,
  )
  for (let i = 0; i < 2; i++) {
    const u = run(t, 0.74 + 0.04 * i, 0.98 + 0.04 * i)
    if (u) at(66 + 34 * i + 8 * u, -124 - 32 * u, -0.2, () => line('M-9 -10 H9 L-9 10 H9', ink, 5), ease(u, 0, 0.3) * (0.8 + 0.4 * i))
  }
}

function cottage({ box, path, oval }: Brushes, wall: string, roof: string, glow: string, dark: number) {
  box(18, -119, 17, 34, 2, roof, ink)
  box(-42, -74, 84, 74, 3, wall, ink)
  path('M-56 -68 L-6 -115 Q0 -120 6 -115 L56 -68 Q58 -63 50 -63 H-50 Q-58 -63 -56 -68', roof, ink)
  path('M-12 0 V-20 Q-12 -32 0 -32 Q12 -32 12 -20 V0', '#6d4354', ink)
  oval(7, -14, 2, 2, cream)
  for (const x of [-24, 24]) {
    box(x - 10, -55, 20, 20, 3, glow, ink)
    if (dark > 0) box(x - 10, -55, 20, 20 * dark, 3, '#4b4675', ink)
  }
}

const neighbors: Scene = (art, [, red, glow], t) => {
  const { at, oval, path, line } = art
  oval(-18, 34, 88, 88, '#f7a8a0')
  path('M-210 60 Q-110 6 -10 58 T210 38 V210 H-210Z', '#6c69ae')
  path('M-210 84 Q0 70 210 84 V210 H-210Z', '#5d9c78')
  const travel = 112 * ease(t, 0.32, 0.67)
  const stand = pop(t, 0.18, 0.31) - ease(t, 0.68, 0.76)
  const lean = ease(t, 0.74, 0.79)
  const sleep = ease(t, 0.79, 0.86)
  const x = -112 + travel
  const base = 92
  const lift = 58 * stand + 5 * stand * sin((travel * tau) / 28) ** 2
  for (const [at0, size] of [
    [-30, 26],
    [44, 20],
  ])
    line(`M${at0 - size} ${-142 + size} h${2 * size}`, '#ffffff66', 8)
  if (stand > 0.02)
    for (const side of [1, 0]) {
      const foot = step(travel, 56, side)
      const hip = side ? 9 : -9
      const dx = foot.x - hip
      const dy = foot.y + lift - 6
      const reach = hypot(dx, dy) || 1
      const bend = Math.sqrt(max(0, 33 ** 2 - (reach / 2) ** 2))
      const knee = [hip + dx / 2 - (bend * dy) / reach, -lift + 6 + dy / 2 + (bend * dx) / reach]
      const leg = `M${hip} ${6 - lift} L${knee[0]} ${knee[1]} L${foot.x} ${foot.y}`
      const toes = `M${foot.x - 9} ${foot.y} H${foot.x + 17} M${foot.x} ${foot.y} l12 -7`
      at(x, base, 0, () => {
        line(leg + toes, ink, 11)
        line(leg + toes, side ? '#e07b2a' : '#ff9d42', 5)
      })
    }
  const wobble = 0.05 * sin(t * 90) * (ease(t, 0.12, 0.15) - ease(t, 0.2, 0.24))
  at(100, base, -0.05 * lean, () => cottage(art, '#f3dcb4', '#3f7f93', glow, max(sleep, 0.55 * (1 - ease(t, 0.5, 0.54)))))
  at(x, base - lift, wobble + 0.05 * lean + 0.03 * stand * sin((travel * tau) / 56), () =>
    cottage(art, '#ffe9cf', red, glow, sleep),
  )
  for (let i = 0; i < 3; i++) {
    const u = (t * 3 + i / 3) % 1
    oval(127 + 10 * u, -32 - 46 * u, 3 + 7 * u, 3 + 7 * u, `rgba(255,255,255,${0.7 * sin(PI * u)})`)
  }
  const heart = pop(t, 0.75, 0.83)
  if (heart > 0) at(44, -62 - 16 * run(t, 0.75, 1), 0, () => path('M0 14 C-34 -8 -13 -28 0 -10 C13 -28 34 -8 0 14', '#fff', ink), heart)
}

// Each world holds the same world at a tenth of the size, so zooming out by 10 is seamless.
const smallWorld: Scene = ({ ctx, oval, box, path, line, at }, [night, brick, glow], t) => {
  const inner = 0.1
  const gx = 0
  const gy = 34
  const zoom = (2 - 1.56 * ease(t, 0.1, 0.8)) % 1
  function world(depth: number) {
    oval(0, 0, 201, 201, night)
    for (let i = 0; i < 9; i++) oval(((i * 97) % 360) - 180, ((i * 41) % 150) - 180, 2, 2, cream)
    path('M-210 78 Q-90 34 20 74 T210 58 V210 H-210Z', '#8fb0d8')
    for (const [x, y, s] of [
      [-142, 116, 1],
      [150, 108, 0.8],
      [-172, 128, 0.7],
    ])
      at(x, y, 0, () => {
        box(-6, -8, 12, 22, 2, '#6b4a4a')
        for (let i = 0; i < 3; i++) path(`M0 ${-104 + i * 26} L${22 + i * 8} ${-56 + i * 26} H${-22 - i * 8}Z`, '#2d6a68', ink)
        path('M0 -104 L13 -76 Q4 -70 0 -76 Q-6 -70 -13 -76Z', '#fff')
      }, s)
    path('M-210 118 Q0 92 210 118 V210 H-210Z', '#e6f0fb')
    box(46, -158, 30, 64, 2, brick, ink)
    box(41, -164, 40, 13, 6, '#fff', ink)
    box(-92, -64, 184, 188, 3, brick, ink)
    for (let i = 0; i < 9; i++) line(`M${i % 2 ? 60 : -86} ${-48 + i * 19} h${24}`, '#00000024', 5)
    path(
      `M-120 -50 Q-62 -92 -8 -148 Q0 -155 8 -148 Q62 -92 120 -50 Q123 -38 108 -40 Q94 -46 82 -38 Q66 -48 48 -38
      Q28 -48 8 -38 Q-14 -48 -34 -38 Q-54 -48 -72 -38 Q-90 -46 -108 -40 Q-123 -38 -120 -50`,
      '#fff',
      ink,
    )
    box(-54, -30, 108, 94, 5, glow, ink)
    path('M-52 -28 H-22 Q-24 16 -46 40 Q-40 52 -42 62 H-52Z M52 -28 H22 Q24 16 46 40 Q40 52 42 62 H52Z', '#e58d86', ink, 2)
    path('M23 62 V48 H37 V62Z', '#5b8fb0', ink, 2)
    line('M37 51 q8 4 0 8', ink, 2)
    at(gx, gy, 0, () => path('M-116 176 H116 L148 292 Q0 312 -148 292Z', '#7a4c3d', ink, 14), inner)
    at(
      gx,
      gy,
      0,
      () => {
        ctx.beginPath()
        ctx.arc(0, 0, 200, 0, tau)
        ctx.clip()
        if (depth) world(depth - 1)
        else oval(0, 0, 200, 200, night)
        ctx.globalAlpha *= 1 - zoom
        line('M-150 -62 Q-128 -122 -74 -146', '#fff', 16)
      },
      inner,
    )
    at(gx, gy, 0, () => oval(0, 0, 200, 200, '', cream, 5 + 9 * (1 - zoom)), inner)
    box(-62, 62, 124, 11, 4, '#fff', ink)
    // The nearest snow has to be gone before the zoom wraps around.
    if (depth === 2) ctx.globalAlpha *= 1 - ease(zoom, 0.45, 0.85)
    for (let i = 0; i < 34; i++) {
      const y = ((i * 61 + t * 420 * (0.7 + (i % 4) * 0.15)) % 420) - 210
      oval(((i * 83) % 400) - 200 + 9 * sin(t * 12 + i), y, 2.4 + (i % 3), 2.4 + (i % 3), '#fff')
    }
  }
  const fx = gx / (1 - inner)
  const fy = gy / (1 - inner)
  ctx.translate(fx, fy)
  ctx.scale(inner ** -zoom, inner ** -zoom)
  ctx.translate(-fx, -fy)
  world(2)
}

const camouflage: Scene = ({ ctx, at, box, oval, path, line }, [plum, orange, mint], t) => {
  const stripes = (angle: number) =>
    at(0, 8, angle, () => {
      for (let i = -10; i <= 10; i++) box(-240, i * 23 - 6, 480, 12, 0, orange)
    })
  stripes(0)
  const turn = ease(t, 0.2, 0.37) + ease(t, 0.62, 0.77)
  const tail = 14 * sin(t * 16)
  const cat = `M-54 -58 Q-64 -104 -60 -148 Q-40 -140 -22 -120 Q0 -126 22 -120 Q40 -140 60 -148 Q64 -104 54 -58
    Q50 -38 38 -28 Q82 24 80 112 Q80 146 48 146 H-48 Q-80 146 -80 112 Q-82 24 -38 -28 Q-50 -38 -54 -58Z
    M60 114 Q${112 + tail * 0.4} 112 ${112 + tail} 44 Q${112 + tail} 24 ${127 + tail} 26
    Q${142 + tail} 28 ${140 + tail} 52 Q${138 + tail * 0.5} 150 48 146Z`
  if (turn % 2) {
    ctx.save()
    ctx.clip(new Path2D(cat))
    box(-200, -200, 400, 400, 0, plum)
    stripes((turn * PI) / 2)
    ctx.restore()
  }
  const there = sin((turn * PI) / 2)
  ctx.save()
  ctx.globalAlpha *= there
  path(cat, '', plum, 5)
  path('M-44 146 Q-44 122 -23 122 Q-2 122 -2 146Z M2 146 Q2 122 23 122 Q44 122 44 146Z', orange, plum, 5)
  line('M-29 144 V134 M-16 144 V134 M16 144 V134 M29 144 V134', plum, 3)
  for (const side of [-1, 1]) line(`M${side * 34} -58 l${side * 46} -7 M${side * 34} -51 l${side * 44} 7`, cream)
  path('M-9 -64 H9 L0 -54Z', '#ff6f91', plum)
  line('M-10 -45 Q-4 -41 0 -48 Q4 -41 10 -45', plum, 4)
  ctx.restore()
  const blink = ease(t, 0.5, 0.52) - ease(t, 0.53, 0.55)
  const look = 5 * (ease(t, 0.38, 0.42) - 2 * ease(t, 0.46, 0.5) + ease(t, 0.56, 0.6))
  for (const x of [-26, 26]) {
    // The right eye stays open a moment longer.
    const shut = x < 0 ? 0.8 : 0.84
    const open = ease(t, 0.1, 0.16) - blink - ease(t, shut, shut + 0.03)
    if (open > 0.05) {
      oval(x, -84, 18, 18 * open, mint, plum, 5)
      oval(x + look, -84, 5, 14 * open, plum)
    }
  }
}

const frog: Scene = ({ ctx, at, box, oval, path, line, star }, [, green, blue], t) => {
  for (let row = 0; row < 12; row++)
    for (const side of [-1, 1])
      for (let i = 0; i < 3; i++) {
        const near = 98 + (row % 2 ? 0 : 26) + (i - 1) * 54
        const w = i ? 48 : row % 2 ? 0 : 22
        if (w) box(side > 0 ? max(98, near) : -max(98, near) - w, -204 + row * 34, w, 28, 6, (row + i) % 3 ? '#6d5c6a' : '#7d6a74')
      }
  const rise = ease(t, 0.1, 0.5)
  const reach = ease(t, 0.42, 0.5) - ease(t, 0.52, 0.62)
  const y = 160 - 82 * rise - 20 * reach
  const size = 0.5 + 0.78 * rise
  const pail = 0.62 + 0.4 * rise
  oval(0, -138, 50, 50, '#1b2354', '#a3909a', 9)
  oval(-14, -152, 13, 13, cream)
  oval(-8, -156, 12, 12, '#1b2354')
  star(24, -158, 6, cream)
  star(12, -128, 5, cream)
  star(-28, -126, 4, cream)
  const apex = y - 128 * size
  line(`M${-42 * pail} ${y} L0 ${apex} L${42 * pail} ${y} M0 ${apex} V-210`, '#d9b27c', 5)
  const taken = ease(t, 0.47, 0.64)
  const look = ease(t, 0.66, 0.7)
  at(
    0,
    y,
    0.05 * sin(t * 20) * (1 - rise),
    () => {
      path('M-40 -62 Q-76 -28 -62 6 Q-52 26 -30 16 H30 Q52 26 62 6 Q76 -28 40 -62Z', green, ink)
      oval(0, -8, 38, 36, '#d9eda2')
      path('M-58 -66 Q-58 -92 -30 -96 H30 Q58 -92 58 -66 Q50 -38 0 -38 Q-50 -38 -58 -66', green, ink)
      for (const x of [-30, 30]) {
        oval(x, -98, 19, 19, green, ink)
        oval(x, -99, 12, 12, cream)
        const blink = 1 - ease(t, 0.72, 0.74) + ease(t, 0.76, 0.78)
        oval(x, -99 - 5 * (1 - look), 6, 7 * blink, ink)
      }
      line(`M-34 -62 Q0 ${-56 + 14 * look} 34 -62`, ink, 4)
      for (const x of [-4, 4]) oval(x, -74, 1.5, 1.5, ink)
      for (const x of [-42, 42]) oval(x, -58, 7, 4, '#f29a8a88')
    },
    size,
  )
  at(
    0,
    y,
    0,
    () => {
      path('M-46 0 L-35 68 Q0 76 35 68 L46 0Z', '#b0744a', ink)
      line('M-19 4 L-15 70 M19 4 L15 70', '#8a5836')
      path('M-43 18 Q0 28 43 18 L41 30 Q0 40 -41 30Z', '#9db1ba', ink)
      path('M-50 -6 H50 V5 Q0 12 -50 5Z', '#c98a5b', ink)
    },
    pail,
  )
  const hand = () => path('M-15 2 Q-15 -14 0 -14 Q15 -14 15 2 Q12 9 6 4 Q0 10 -6 4 Q-12 9 -15 2', green, ink)
  for (const side of [-1, 1]) at(side * 27 * size, y - 1, 0, hand, size * 0.8)
  at(mix(0, 6, taken), mix(-138, y - 122 * size, taken) - 34 * sin(PI * taken), 0.12 * taken + 0.5 * sin(PI * taken), () => {
    const shape = new Path2D()
    shape.ellipse(0, 0, 46 + 14 * taken, 46 - 20 * taken, 0, 0, tau)
    ctx.fillStyle = blue
    ctx.fill(shape)
    ctx.save()
    ctx.clip(shape)
    oval(24, -14, 13, 12, '#ffd45e')
    at(-44 + 60 * t, 6, 0, () => path('M-26 10 Q-36 -4 -18 -8 Q-8 -24 8 -11 Q28 -12 24 10Z', '#fff'))
    ctx.restore()
    ctx.lineWidth = 3
    ctx.strokeStyle = ink
    ctx.stroke(shape)
  })
}

const roofs: Scene = ({ at, box, oval, path, line }, [, red, teal], t) => {
  oval(-46, 6, 74, 74, '#f58a63')
  path('M-210 58 Q-120 14 -20 52 T210 36 V210 H-210Z', '#e6a57c')
  // x, wall height, wall color, then the seat in the V: places back and side.
  const homes = [
    [-134, 56, '#fff4db', 2, 1],
    [-70, 88, '#cfe3d6', 2, -1],
    [-2, 62, '#f6dcae', 1, 1],
    [66, 98, '#fff4db', 1, -1],
    [132, 58, '#cfe3d6', 0, 0],
  ] as const
  homes.forEach(([x, height, wall], i) => {
    const leave = 0.2 + 0.05 * (4 - i)
    const peek = 27 * pop(t, leave + 0.16, leave + 0.25)
    const top = 104 - height
    at(x, top - peek, 0, () => {
      oval(0, 14, 13, 14, ['#d99a6c', '#8f5a3f', '#f0c39d'][i % 3], ink)
      path('M-15 10 Q-13 -12 6 -12 Q22 -10 24 8 Q14 2 13 8 Q0 2 -15 10', i % 2 ? '#6c8fc4' : '#e8b647', ink)
      oval(24, 9, 4, 4, cream, ink, 2)
      for (const eye of [-3, 7]) oval(eye, 14, 1.8, 2.4, ink)
    })
    box(x - 27, top, 54, height + 10, 2, wall, ink)
    box(x - 14, top + 34, 13, 15, 2, '#ffcf66', ink)
    box(x + 5, top + 34, 13, 15, 2, '#ffcf66', ink)
  })
  path('M-210 102 Q0 88 210 102 V210 H-210Z', teal)
  homes.forEach(([x, height, , back, side], i) => {
    const leave = 0.2 + 0.05 * (4 - i)
    const u = ease(t, leave, leave + 0.36)
    const shake = sin(t * 150) * 0.06 * (ease(t, leave - 0.08, leave - 0.04) - u)
    const flap = (0.5 - 0.5 * cos((t - leave) * 62)) * ease(t, leave, leave + 0.05)
    const gx = 88 - back * 46 + 46 * ease(t, 0.7, 1)
    const gy = -96 + side * back * 25 - 14 * ease(t, 0.7, 1)
    at(mix(x, gx, u), mix(104 - height, gy, u) - 40 * sin(PI * u) * (1 - u) + 7 * flap, shake - 0.12 * u, () => {
      const tip = 2 - 44 * flap
      const ridge = -40 + 20 * u
      const span = 38 + 12 * u
      const top = mix((ridge + tip) / 2, ridge + 0.2 * tip - 4, u)
      const under = 2 - 14 * flap
      const tile = mix(tip / 2 - 13, ridge + 0.3 * tip + 6, u)
      path(
        `M0 ${ridge} Q${19 + 3 * u} ${top} ${span} ${tip} Q19 ${under} 0 2 Q-19 ${under} ${-span} ${tip} Q${-19 - 3 * u} ${top} 0 ${ridge}`,
        red,
        ink,
      )
      line(`M-17 ${tile} L0 ${ridge + 14 - 4 * u} L17 ${tile}`, '#ffb08a')
    }, 1 - 0.3 * u)
  })
}

const boots: Scene = ({ at, box, oval, path, line, star }, [, red, violet], t) => {
  path('M-210 128 H210 V210 H-210Z', '#79bfa3')
  box(-188, 14, 376, 15, 5, '#b67c51', ink)
  for (const x of [-168, 166]) box(x - 6, 29, 12, 112, 3, '#9b6540', ink)
  const socks = ['#ffd15c', '#5d8fd6', '#f58fb0', '#fff4db', '#ff9a4d']
  const stuck = ease(t, 0.53, 0.56) - ease(t, 0.635, 0.65)
  const boot = () => {
    path('M-11 -20 H9 L10 2 Q24 4 24 14 V18 H-11Z', red, ink)
    box(-13, 14, 38, 7, 3, '#8d2f2a', ink)
    box(-13, -23, 25, 8, 3, '#ff8a72', ink)
  }
  const drop = 60
  const thrown = (i: number) => {
    const last = i === 8
    const off = last ? 0.64 : 0.14 + 0.043 * i
    const u = run(t, off, off + (last ? 0.12 : 0.08))
    if (!u) return
    const hop = (last ? 170 : 8) * sin(PI * u)
    at(
      mix(-138 + i * 29, -120 + i * 29, u),
      mix(16 + drop - 8, 143, u * u) - hop,
      last ? tau * u : 0.12 * sin(PI * u),
      boot,
      0.8,
    )
  }
  for (let i = 0; i < 9; i++) {
    const last = i === 8
    const off = last ? 0.64 : 0.14 + 0.043 * i
    const x = -138 + i * 29
    const free = ease(t, 0.72, 0.8)
    const kick = 0.07 * sin(t * 24 + i) + 0.35 * sin(t * 48 - i * 0.9) * free + (last ? 0.22 * sin(t * 170) * stuck : 0)
    at(x, 16, kick, () => {
      line(`M0 0 V${drop - 14}`, ink, 11)
      line(`M0 0 V${drop - 14}`, violet, 6)
      path(`M-6 ${drop - 30} H6 V${drop - 6} Q20 ${drop - 5} 18 ${drop + 5} H-6Z`, socks[i % 5], ink)
      line(`M-5 ${drop - 21} H5`, i % 5 === 3 ? red : cream, 4)
      if (t <= off) at(0, drop - 8 + (last ? 7 * stuck : 0), 0, boot, 0.8)
    })
    if (!last) thrown(i)
  }
  for (let i = 0; i < 9; i++) oval(-140 + i * 29, -4 - 5 * sin(t * 14 - i * 0.8), 24, 25, i % 2 ? '#8a5cb5' : '#a77bd0', ink)
  const happy = ease(t, 0.76, 0.79)
  at(124, -44 + 3 * sin(t * 14 - 8), 0.12 * stuck, () => {
    for (const side of [-1, 1]) {
      line(`M${side * 12} -30 Q${side * 14} -56 ${side * 30} ${-62 + 4 * sin(t * 20 + side)}`, ink, 5)
      oval(side * 30, -62 + 4 * sin(t * 20 + side), 6, 6, '#ffd15c', ink)
    }
    oval(0, 0, 40, 38, '#a77bd0', ink)
    for (const x of [-15, 13]) {
      if (happy > 0.5) line(`M${x - 8} -4 q8 -10 16 0`, ink, 4)
      else {
        oval(x, -6, 10, 12, cream, ink)
        oval(x - 3, -1, 4.5, 5.5, ink)
      }
    }
    for (const x of [-26, 25]) oval(x, 9, 6, 4, '#f58fb0')
    if (stuck > 0.4) line('M-8 18 q3 -5 6 0 t6 0', ink)
    else line(`M-9 14 Q0 ${17 + 9 * happy} 9 14`, ink)
  })
  thrown(8)
  const burst = run(t, 0.64, 0.74)
  for (let i = 0; i < 5; i++) {
    const a = 0.3 + (i * PI) / 5
    star(94 + 50 * burst * cos(a), 80 + 44 * burst * sin(a), 11 * sin(PI * burst), '#fff')
  }
}

const tally: Scene = ({ at, box, line, oval, star }, [, chalk, wood], t) => {
  at(-20, -70, -0.12, () => oval(0, 0, 130, 40, '#ffffff0a'))
  at(40, 30, 0.08, () => oval(0, 0, 124, 34, '#ffffff0a'))
  const floor = 126
  box(-210, floor - 9, 420, 20, 0, wood, ink)
  box(-210, floor + 11, 420, 90, 0, '#1b302b')
  box(-128, floor - 23, 60, 17, 4, '#d8674f', ink)
  box(-128, floor - 14, 60, 8, 3, cream, ink)
  const stroke = (x1: number, y1: number, x2: number, y2: number, width = 8) => line(`M${x1} ${y1} L${x2} ${y2}`, chalk, width)
  // The two marks nearest the end of the queue stay for the check mark.
  const queue: { x: number; y: number; cross: boolean }[] = []
  for (let column = 9; column >= 0; column--)
    for (const row of [1, 0]) {
      const group = column < 5 ? 0 : 1
      const place = column % 5
      queue.push({ x: -98 + group * 126 + (place === 4 ? 33 : place * 22), y: -72 + row * 90, cross: place === 4 })
    }
  const stay = [queue.findIndex((m) => m.cross && m.x < 0 && m.y < 0), queue.findIndex((m) => m.x === -98 && m.y < 0)]
  let turn = 0
  queue.forEach(({ x, y, cross }, i) => {
    const half: Point = cross ? [52, -22] : [2.5 * sin(i * 5), 29]
    if (stay.includes(i)) {
      const u = ease(t, 0.62, 0.78)
      const hop = -26 * sin(PI * u)
      const [from, to]: [Point, Point] = cross
        ? [[-12, 50], [66, -76]]
        : [[-62, -4], [-12, 50]]
      stroke(
        mix(x - half[0], from[0], u),
        mix(y - half[1], from[1], u) + hop,
        mix(x + half[0], to[0], u),
        mix(y + half[1], to[1], u) + hop,
        8 + 8 * u,
      )
      return
    }
    const start = 0.12 + 0.021 * turn++
    const down = run(t, start, start + 0.07)
    const walked = 1500 * max(0, t - start - 0.07)
    const px = x + walked
    if (px > 225) return
    const angle = cross ? ease(down, 0, 0.7) * -1.17 : 0
    const reach = mix(1, cross ? 0.44 : 0.76, down)
    const c = cos(angle) * reach
    const s = sin(angle) * reach
    const hx = half[0] * c - half[1] * s
    const hy = half[0] * s + half[1] * c
    const stand = floor - 46
    const py = mix(y, stand, down * down) - 14 * sin(PI * down) - 3 * abs(sin(walked / 9))
    if (down > 0.6) {
      const swing = walked ? 9 * sin(walked / 9) : 5
      const hip = py + abs(hy)
      const foot = min(floor, hip + 25)
      line(`M${px} ${hip} L${px + swing} ${foot} h5 M${px} ${hip} L${px - swing} ${foot} h5`, chalk, 4)
    }
    stroke(px - hx, py - hy, px + hx, py + hy)
  })
  const dust = run(t, 0.75, 0.93)
  for (let i = 0; i < 5; i++) {
    const a = (i * tau) / 5 - 0.24
    star(2 + (70 + 50 * dust) * cos(a), -12 + (66 + 44 * dust) * sin(a), 19 * sin(PI * dust), '#ffe08a')
  }
}

const unravel: Scene = (art, [night, , gold], t) => {
  const { ctx, at, oval, path, line } = art
  const rows = 16
  const height = 22
  const pulled = rows * mix(run(t, 0.13, 0.64), ease(t, 0.13, 0.64), 0.6)
  const current = Math.floor(pulled)
  const color = (row: number, shade = 0) => `hsl(${262 + row * 9} ${62 + row * 2}% ${44 + row * 1.7 - shade}%)`
  sky(art, t)
  let edge = 0
  for (let row = current; row < rows; row++) {
    const y = -200 + row * height
    let from = -200
    let to = 200
    if (row === current) {
      edge = 400 * (pulled - current) - 200
      if (row % 2) from = edge
      else to = edge = -edge
    }
    if (to - from < 1) continue
    ctx.fillStyle = color(row, 10)
    ctx.fillRect(from, y, to - from, height + 0.6)
    let stitches = ''
    for (let x = Math.ceil(from / 20) * 20; x <= to - 20; x += 20) stitches += `M${x + 2} ${y + 3} l8 14 l8 -14`
    line(stitches, color(row), 7)
  }
  path('M-210 136 Q-110 108 0 132 T210 126 V210 H-210Z', '#0f1130')
  at(-104, 122, 0, () => {
    path('M-20 6 V-14 L0 -31 L20 -14 V6Z', '#0f1130')
    ctx.fillStyle = gold
    ctx.fillRect(-5, -12, 9, 10)
  })
  const wound = pulled / rows
  const rise = ease(t, 0.65, 0.81)
  const r = 9 + 47 * Math.sqrt(wound)
  const x = mix(70 - 26 * wound, 26, rise)
  const y = mix(132 - r, -52, rise)
  if (current < rows) {
    const ey = -200 + (current + 0.5) * height
    const slack = `${edge + 34 * sin(t * 40)} ${mix(ey, y, 0.35)} ${x + 60} ${mix(ey, y, 0.55)}`
    line(`M${edge} ${ey} C${slack} ${x + r * 0.7} ${y - r * 0.6}`, color(current), 6)
  }
  if (rise > 0) for (const glow of [1.75, 1.35]) oval(x, y, r * glow, r * glow, `rgba(255,214,130,${0.16 * rise})`)
  at(x, y, pulled * 0.9 - rise * 2, () => {
    oval(0, 0, r, r, color(max(0, current - 1), 5), night)
    ctx.beginPath()
    ctx.arc(0, 0, r - 1.5, 0, tau)
    ctx.clip()
    for (let i = 0; i < 12; i++) {
      const row = current - 12 + i
      if (row < 0) continue
      at(0, 0, row * 2.1, () => {
        for (const bend of [-0.35, 0, 0.35])
          line(`M${-r} ${r * bend} Q0 ${r * (bend * 1.6 - 0.5)} ${r} ${r * bend}`, color(row), r * 0.11)
      })
    }
  })
  if (rise > 0) line(`M${x + r * 0.5} ${y + r * 0.86} q${14 + 6 * sin(t * 16)} 22 ${2 + 4 * sin(t * 16)} 44`, color(rows - 1), 5)
}

const preserves: Scene = ({ ctx, at, box, oval, path, line }, [, dusk, sun], t) => {
  const pour = ease(t, 0.16, 0.68)
  const rim = (x: number) => Math.sqrt(max(0, 206 ** 2 - x ** 2))
  // A band of land from its skyline down to the edge of the disc.
  const land = (skyline: (x: number) => number): Point[] => {
    const xs = Array.from({ length: 53 }, (_, i) => -206 + (i * 412) / 52)
    return [...xs.map((x): Point => [x, min(skyline(x), rim(x))]), ...xs.reverse().map((x): Point => [x, rim(x)])]
  }
  const pine = (x: number, y: number, s: number): Point[] => [
    [x, y - 74 * s],
    [x + 12 * s, y - 44 * s],
    [x + 7 * s, y - 44 * s],
    [x + 22 * s, y],
    [x - 22 * s, y],
    [x - 7 * s, y - 44 * s],
    [x - 12 * s, y - 44 * s],
  ]
  const evening: [string, Point[]][] = [
    [dusk, circle(0, 0, 206)],
    ['#ffb877', land((x) => 6 - 14 * sin(x / 70))],
    [sun, circle(66, -34, 48)],
    ['#b0588c', land((x) => 26 - 40 * sin(x / 52 + 0.6))],
    ['#6b3f7c', land((x) => 66 + 22 * sin(x / 60))],
    ['#2f5a63', land((x) => 112 - 14 * cos(x / 80))],
    ['#1f3f4c', pine(-128, 112, 1.1)],
    ['#1f3f4c', pine(-92, 106, 0.75)],
    ['#1f3f4c', pine(130, 112, 0.95)],
  ]
  const show = (place: (point: Point) => Point) => {
    for (const [color, points] of evening) path(polygon(points.map(place)), color)
  }
  const glass = 'M-40 0 V10 Q-40 20 -52 27 Q-64 35 -64 50 V132 Q-64 146 -50 146 H50 Q64 146 64 132 V50 Q64 35 52 27 Q40 20 40 10 V0Z'
  const jar = (label: string, fill: () => void) => {
    path(glass, '#ffffff1c')
    ctx.save()
    ctx.clip(new Path2D(glass))
    fill()
    ctx.restore()
    path(glass, '', cream, 5)
    line('M-49 54 V104', '#ffffffa0', 6)
    if (!label) return
    box(-36, 94, 72, 30, 4, cream, ink, 2)
    ctx.fillStyle = ink
    ctx.font = '800 17px system-ui'
    ctx.textAlign = 'center'
    ctx.fillText(label, 0, 115, 64)
  }
  const lid = (color: string) => {
    box(-47, -17, 94, 23, 6, color, ink)
    line('M-32 -11 V0 M-16 -11 V0 M0 -11 V0 M16 -11 V0 M32 -11 V0', '#00000038')
  }
  const warm = ease(t, 0.7, 0.8)
  if (pour) {
    if (warm) for (const r of [128, 98]) oval(0, 76, r, r, `rgba(255,170,100,${0.17 * warm})`)
    box(-210, 146, 420, 15, 0, '#a86f4c', ink)
    box(-210, -56, 420, 11, 0, '#a86f4c', ink)
    for (const [i, color] of ['#8f86c9', '#e6b655', '#7fb58a', '#d98a9e'].entries())
      at(-108 + i * 72, -130, 0, () => {
        jar('', () => {
          box(-70, 30, 140, 120, 0, color)
          path('M-70 104 Q-20 74 20 102 T70 92 V150 H-70Z', '#00000026')
        })
        lid(i % 2 ? '#b8574c' : '#5e8794')
      }, 0.5)
    for (const side of [-1, 1])
      at(side * 116, 36, 0, () => {
        jar(side < 0 ? 'MON' : 'TUE', () => {
          box(-70, 24, 140, 130, 0, side < 0 ? '#6f97b8' : '#cfe4ee')
          if (side < 0) for (let i = 0; i < 12; i++) line(`M${-54 + ((i * 37) % 112)} ${38 + ((i * 29) % 90)} l-5 13`, '#dcecf6')
          else {
            path('M-70 92 Q-10 62 70 88 V150 H-70Z', '#fff')
            for (let i = 0; i < 12; i++) oval(-54 + ((i * 37) % 112), 36 + ((i * 29) % 60), 3, 3, '#fff')
          }
        })
        lid(side < 0 ? '#4f7fa0' : '#8fb7a4')
      }, 0.76)
  }
  const mouth: Point = [0, 4]
  if (pour < 1)
    show(([x, y]) => {
      const dx = x - mouth[0]
      const dy = y - mouth[1]
      const pull = ease(pour * 1.95 - 0.95 * (hypot(dx, dy) / 216), 0, 1)
      const a = 2.6 * pull
      const s = 1 - pull
      return [mouth[0] + s * (dx * cos(a) - dy * sin(a)), mouth[1] + s * (dx * sin(a) + dy * cos(a))]
    })
  const full = ease(t, 0.26, 0.7)
  jar('TODAY', () => {
    const level = 150 - 124 * full
    ctx.beginPath()
    ctx.moveTo(-70, 160)
    for (let x = -70; x <= 70; x += 7) ctx.lineTo(x, level + 5 * sin(x / 13 + t * 40) * (1 - ease(t, 0.68, 0.76)))
    ctx.lineTo(70, 160)
    ctx.clip()
    show(([x, y]) => [x * 0.44, 72 + y * 0.44])
  })
  const twist = ease(t, 0.71, 0.79)
  if (t > 0.66) at(0, -190 * (1 - ease(t, 0.66, 0.76)) - 1, 0.3 * (1 - twist), () => lid('#d9584a'))
}

const shiftChange: Scene = (art, [day, red, night], t) => {
  const { ctx, at, box, oval, path, line, star } = art
  const land = (dark: boolean) => {
    box(-210, -210, 420, 420, 0, dark ? night : day)
    if (dark) sky(art, t)
    else
      for (const [x, y, s] of [
        [118, -92, 1],
        [-138, -18, 0.7],
      ])
        at(x, y, 0, () => path('M-38 12 Q-48 -8 -24 -11 Q-10 -32 10 -15 Q36 -18 36 12Z', '#fff'), s)
    path('M-210 74 Q-90 40 30 70 T210 58 V210 H-210Z', dark ? '#2a4467' : '#a5d678')
    path('M-210 104 Q0 78 210 104 V210 H-210Z', dark ? '#1f3553' : '#7cbd62')
    path('M-34 112 H34 Q50 158 96 210 H-96 Q-50 158 -34 112', dark ? '#3d5272' : '#ecd9a4')
  }
  land(false)
  const flood = ease(t, 0.4, 0.66)
  if (flood) {
    ctx.save()
    const r = 330 * flood
    ctx.clip(new Path2D(polygon(circle(0, 30, 1).map(([x, y], i): Point => {
      const ripple = r * (1 + 0.05 * sin((i * tau * 7) / 64 + t * 14))
      return [x * ripple, 30 + (y - 30) * ripple]
    }))))
    land(true)
    ctx.restore()
  }
  const open = ease(t, 0.31, 0.43) - ease(t, 0.72, 0.8)
  const inside = ease(t, 0.52, 0.66)
  const knock = max(0, sin(run(t, 0.12, 0.29) * 3 * PI) ** 2 - 0.1) * (t < 0.29 ? 1 : 0)
  const warm = ease(t, 0.78, 0.82)
  if (warm) path('M-38 112 H38 L62 134 H-62Z', `rgba(255,218,120,${0.75 * warm})`)
  box(-56, -76, 112, 190, 5, '#8a5638', ink)
  ctx.save()
  ctx.beginPath()
  ctx.rect(-44, -64, 88, 178)
  ctx.clip()
  box(-44, -64, 88, 178, 0, night)
  for (let i = 0; i < 9; i++) star(-34 + ((i * 29) % 71), -50 + ((i * 67) % 155), 5, cream)
  if (inside) box(-44, -64, 88, 178, 0, `rgba(255,233,168,${inside})`)
  ctx.restore()
  const leave = ease(t, 0.46, 0.65)
  const arrive = ease(t, 0.42, 0.62)
  const sunAt: Point = [mix(-106, 0, leave), mix(-96, 26, leave) - 30 * sin(PI * leave)]
  const face = (sleepy: boolean, color: string) => {
    for (const x of [-9, 9]) line(sleepy ? `M${x - 5} -2 q5 5 10 0` : `M${x} -5 v5`, color, 4)
    line('M-6 9 Q0 14 6 9', color)
  }
  if (arrive) {
    const moon: Point = [mix(0, 104, arrive), mix(26, -92, arrive) + 26 * sin(PI * arrive)]
    at(...moon, 0, () => {
      oval(0, 0, 32, 32, cream, ink)
      oval(16, 14, 5, 5, '#e2d3b4')
      oval(-17, -14, 4, 4, '#e2d3b4')
      face(false, ink)
    }, 0.3 + 0.7 * arrive)
  }
  const sun = () =>
    at(...sunAt, 0, () => {
      for (let i = 0; i < 10; i++) at(0, 0, t * 3 + (i * tau) / 10, () => line('M0 43 v9', '#ffc845', 7))
      oval(0, 0, 35, 35, '#ffd45e', ink)
      face(leave > 0.3, ink)
    }, 1 - 0.38 * leave)
  // Once inside, the sun is behind the closing door.
  if (leave === 1) sun()
  // The leaf swings on its left edge, past square, toward the viewer.
  const swing = open * 1.95
  const reach = 88 * cos(swing)
  const near = 15 * sin(swing)
  const spread = 3 * knock
  const leaf = (u: number, v: number) => `${-44 + reach * u + spread * u} ${mix(-64 - near * u, 113 + near * u, v)}`
  const panel = (u1: number, v1: number, u2: number, v2: number) => `M${leaf(u1, v1)} L${leaf(u2, v1)} L${leaf(u2, v2)} L${leaf(u1, v2)}Z`
  path(panel(0, 0, 1, 1), red, ink)
  for (const [top, bottom] of [
    [0.07, 0.45],
    [0.55, 0.93],
  ])
    path(panel(0.15, top, 0.85, bottom), '#00000022', ink, 2)
  const [kx, ky] = leaf(0.87, 0.5).split(' ').map(Number)
  oval(kx, ky, 2 + 4 * abs(cos(swing)), 6, '#ffd45e', ink)
  if (knock)
    for (const side of [-1, 1])
      for (const slant of [-1, 0, 1]) line(`M${side * 69} ${slant * 24 - 6} l${side * 21 * knock} ${slant * 12 * knock}`, ink, 6)
  if (leave < 1) sun()
  if (warm) path('M-43 -63 H43 V112 H-43Z', '', `rgba(255,218,120,${warm})`, 4)
}

const dumplings: Scene = ({ ctx, at, oval, box, path, line }, [, broth, blue], t) => {
  oval(0, 0, 192, 192, '', blue, 5)
  for (let i = 0; i < 28; i++) at(0, 0, (i * tau) / 28, () => path('M0 -186 Q9 -178 0 -171 Q-9 -178 0 -186', blue))
  oval(0, 0, 165, 165, broth, blue, 6)
  ctx.save()
  ctx.beginPath()
  ctx.arc(0, 0, 162, 0, tau)
  ctx.clip()
  for (let i = 0; i < 5; i++) {
    const noodle = `M${-44 - i * 22} ${20 - i * 9} Q${-20 - i * 8} ${-60 - i * 14} ${50 + i * 12} ${-30 - i * 12}`
    at(0, 0, t * 0.7 + i * 1.3, () => line(noodle, '#f3bd68', 6))
  }
  for (let i = 0; i < 11; i++) {
    const a = i * 2.4 + t * 0.5
    const r = 42 + ((i * 37) % 108)
    oval(r * cos(a), r * sin(a), 7, 6, '#d6ec9a', '#5f9a4e', 4)
  }
  const guests = [
    [6, -88],
    [-86, -52],
    [92, -30],
    [-2, -4],
    [-98, 38],
    [84, 60],
    [-10, 92],
  ]
  const visit = ease(t, 0.33, 0.5) - ease(t, 0.63, 0.72)
  guests.forEach(([x, y], i) => {
    const late = i === 3
    const dive = late ? 0.485 : 0.4 + 0.012 * i
    const back = 0.71 + 0.012 * i
    const up = pop(t, 0.06 + 0.025 * i, 0.17 + 0.025 * i) - ease(t, dive, dive + 0.05) + pop(t, back, back + 0.08)
    const scared = late ? ease(t, 0.455, 0.47) : ease(t, 0.35, 0.37)
    const safe = t > 0.68
    const bob = 2 * sin(t * 20 + i * 2)
    for (const [start, end] of [
      [0.08 + 0.025 * i, 0.26 + 0.025 * i],
      [dive, dive + 0.16],
      [back, back + 0.14],
    ]) {
      const u = run(t, start, end)
      if (u && u < 1) oval(x, y + 14, 30 + 34 * u, 12 + 14 * u, '', `rgba(255,244,219,${0.8 * (1 - u)})`, 4)
    }
    if (up < 0.03) return
    ctx.save()
    ctx.beginPath()
    ctx.ellipse(x, y - 40, 60, 60, 0, 0, tau)
    ctx.clip()
    at(x, y + 62 * (1 - up) + bob, 0.05 * sin(t * 14 + i), () => {
      path('M-40 16 Q-42 -14 -18 -24 Q-12 -31 -6 -26 Q0 -34 6 -26 Q12 -31 18 -24 Q42 -14 40 16 Q0 36 -40 16', '#fff3dc', ink)
      line('M-18 -22 Q-14 -14 -16 -9 M-6 -25 Q-4 -17 -5 -11 M6 -25 Q4 -17 5 -11 M18 -22 Q14 -14 16 -9', '#d3b48c')
      for (const eye of [-11, 11]) {
        if (scared && !safe) {
          oval(eye, 2, 5.5, 6.5, '#fff', ink, 2)
          oval(eye + 1.5, 0, 2.2, 2.6, ink)
        } else line(`M${eye - 5} 2 q5 ${safe ? -7 : 5} 10 0`, ink)
      }
      for (const cheek of [-22, 22]) oval(cheek, 8, 5, 3, '#f5a98f')
      if (scared && !safe) oval(0, 11, 3, 3.5, ink)
      else line('M-5 9 Q0 14 5 9', ink)
    })
    ctx.restore()
    line(`M${x - 38} ${y + 14} Q${x} ${y + 25} ${x + 38} ${y + 14}`, '#f8cf86', 4)
  })
  for (let i = 0; i < 9; i++) {
    const u = (t * 5 + i * 0.37) % 1
    const [x, y] = guests[i % 7]
    const hidden = ease(t, 0.46, 0.52) - ease(t, 0.7, 0.73)
    if (hidden) oval(x + 14 * sin(i * 4), y + 8 - 8 * u, 6 * sin(PI * u) * hidden, 5 * sin(PI * u) * hidden, '#fbdc9c', '#b87a2b', 2)
  }
  ctx.restore()
  const pinch = 0.075 - 0.06 * sin(run(t, 0.5, 0.63) * 3 * PI) ** 2
  at(mix(190, 2, visit), mix(-250, -8, visit), 0.62, () => {
    for (const side of [-1, 1])
      at(0, -330, side * pinch, () => {
        path('M-9 0 H9 L4 322 Q0 328 -4 322Z', '#c2453a', ink)
        box(-7.5, 120, 15, 12, 1, '#ffd36a', ink, 2)
      })
  })
}

const thumbprint: Scene = ({ ctx, at, oval, path, line }, [paper, blue, skin], t) => {
  line('M-128 -128 H34 M-150 -100 H96 M-160 -72 H-20', '#d9c6a4', 8)
  line('M-150 118 H150', '#b9a684', 4)
  const press = ease(t, 0.06, 0.24) - ease(t, 0.31, 0.45)
  const melt = ease(t, 0.45, 0.64)
  const cy = 12 + 22 * melt
  const wide = mix(8.6, 19.5, melt)
  const tall = mix(11.6, 9.2, melt)
  if (melt) oval(0, cy, 9 * wide, 9 * tall, `rgba(112,190,222,${melt})`)
  if (t > 0.24) {
    const flow = 2.6 * ease(t, 0.46, 1.1)
    for (let i = 0; i < 9; i++) {
      const k = ((i + flow) % 9) + 0.45
      if (k > 8.4 && !melt) continue
      const points = circle(0, 0, 1).map(([x, y], j): Point => {
        const a = (j * tau) / 64
        const whorl = 1 + (1 - melt) * (0.07 * sin(2 * a + k * 0.5) + 0.03 * sin(5 * a + k)) + 0.012 * melt * sin(6 * a + t * 30)
        return [x * k * wide * whorl, cy + y * k * tall * whorl]
      })
      ctx.save()
      ctx.setLineDash([54 + 23 * ((i * 5) % 4), mix(9, 5, melt)])
      ctx.globalAlpha *= 1 - ease(k, 7.6, 8.8) * melt
      path(polygon(points), '', melt > 0.5 ? '#3c6fb4' : blue, mix(6, 4, melt))
      ctx.restore()
    }
  }
  if (melt) {
    const row = t * 46
    const pull = sin(row)
    const x = -8 + 96 * ease(t, 0.62, 1)
    at(x, cy - 2 + 1.5 * sin(t * 25), 0.03 * sin(t * 25), () => {
      path('M-46 8 Q0 24 46 8 Q30 26 0 26 Q-30 26 -46 8', '#2c5f9a66')
      at(-4 - 5 * pull, -6, -0.2 * pull, () => {
        path('M-11 0 Q-13 -30 0 -32 Q13 -30 11 0Z', '#e2a13c', ink)
        oval(0, -42, 11, 11, skin, ink)
        path('M-19 -46 Q0 -54 19 -46 Q12 -44 9 -48 Q6 -60 0 -60 Q-6 -60 -9 -48 Q-12 -44 -19 -46', '#f0d58c', ink)
      })
      path('M-50 -8 Q0 4 50 -8 Q42 16 24 17 H-24 Q-42 16 -50 -8', '#d2553f', ink)
      line('M-42 0 Q0 11 42 0', '#ff9a7d')
      const oar = `M${14 - 9 * pull} -20 L${20 + 18 * pull} ${22 + 5 * cos(row)}`
      line(oar, ink, 9)
      line(oar, '#f3dcb4', 4)
      const arm = `M${-2 - 9 * pull} -26 L${14 - 9 * pull} -17`
      line(arm, ink, 10)
      line(arm, '#e2a13c', 5)
    }, melt)
  }
  if (press > 0)
    at(70 * (1 - press), 14 + 330 * (1 - press), 0.12 * (1 - press), () => {
      path('M-84 260 Q-74 120 -76 20 Q-76 -104 0 -104 Q76 -104 76 20 Q74 120 84 260Z', skin, ink, 4)
      path('M-46 -22 Q-48 -86 0 -86 Q48 -86 46 -22 Q44 4 0 4 Q-44 4 -46 -22', '#f3cdb0', ink)
      path('M-38 -52 Q-30 -78 0 -78 Q30 -78 38 -52 Q0 -66 -38 -52', paper)
      line('M-34 66 Q0 76 34 66 M-28 82 Q0 90 28 82', '#8f5236', 4)
    })
}

export const dreamScenes: Record<string, Scene> = {
  sardines,
  neighbors,
  'small-world': smallWorld,
  camouflage,
  frog,
  roofs,
  boots,
  tally,
  unravel,
  preserves,
  'shift-change': shiftChange,
  dumplings,
  thumbprint,
}
