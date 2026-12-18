import { brushes, ease, tau, type Brushes } from './art'

const cream = '#fff4db'
const ink = '#182237'
type Palette = readonly [string, string, string]
type Scene = (art: Brushes, palette: Palette, t: number) => void

// Draw in a 400-unit circle. The same frame works in portrait and landscape.
export function drawScene(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  palette: Palette,
  width: number,
  height: number,
  t: number,
) {
  const size = Math.min(540, width * 0.88, height * 0.78)
  const fade = ease(t, 0, 0.11) * (1 - ease(t, 0.88, 1))
  ctx.globalAlpha = fade
  ctx.fillStyle = '#12172a55'
  ctx.fillRect(0, 0, width, height)
  ctx.translate(width / 2, height / 2)
  const scale = (size / 400) * (0.92 + 0.08 * fade)
  ctx.scale(scale, scale)
  const art = brushes(ctx)
  art.oval(0, 7, 202, 202, '#10142a44')
  art.oval(0, 0, 200, 200, palette[0], cream, 5)
  ctx.beginPath()
  ctx.arc(0, 0, 200, 0, tau)
  ctx.clip()
  scene(art, palette, t)
}

const lotus: Scene = ({ oval, at, path, line }, [dark, water, pink], t) => {
  const fall = ease(t, 0.08, 0.34)
  const open = ease(t, 0.33, 0.77)
  for (let i = 0; i < 4; i++) {
    const wave = ease(t, 0.31 + i * 0.08, 0.85 + i * 0.08)
    oval(0, 57, 230 * wave, 53 * wave, '', water, 3 * (1 - wave) + 0.1)
  }
  if (fall < 1) at(0, -160 + 214 * fall, 0, () => path('M0 -38 C-38 14 38 14 0 -38', water))
  at(
    0,
    52,
    0,
    () => {
      oval(0, 0, 106, 17, water)
      line('M-73 4 Q-31 -8 54 4', dark, 2)
      for (const i of [-3, 3, -2, 2, -1, 1, 0]) {
        at(
          0,
          0,
          i * (0.08 + 0.42 * open),
          () => {
            path('M0 0 Q-58 -42 0 -117 Q58 -42 0 0', i % 2 ? pink : cream, dark)
            path('M0 -6 Q-23 -39 0 -90 Q23 -39 0 -6', '#cc436655')
          },
          1 - Math.abs(i) * 0.06,
        )
      }
      oval(0, -8, 25, 9, '#ffd175')
    },
    ease(t, 0.31, 0.57),
  )
}

const sand: Scene = ({ oval }, colors, t) => {
  for (let i = 0; i < 900; i++) {
    const a = (tau * (i % 90)) / 90
    const ring = Math.floor(i / 90)
    const r = (ring + 1) * (12 + 4 * Math.cos(a * 9))
    const wind = ease(t, 0.64 + 0.0006 * r * Math.cos(a) + 0.04 * Math.sin(i * 91), 0.94)
    const x = r * Math.cos(a) + wind * (430 + 60 * Math.sin(i))
    const y = r * Math.sin(a) + wind * (80 * Math.sin(i * 43) - 55)
    const size = (1.9 + ring * 0.16) * ease(t, ring * 0.043, 0.13 + ring * 0.043)
    oval(x, y, size, size, ring % 3 ? colors[ring % 3] : cream)
  }
}

const koi: Scene = ({ ctx, oval, at, line, path }, [night, water, red], t) => {
  oval(0, -109, 51, 51, cream)
  for (let y = 0; y < 12; y++) {
    const w = Math.sqrt(36 - (y - 6) ** 2) * 9
    const offset = 5 * Math.sin(t * 23 + y)
    const bite = ease(t, 0.4, 0.45) * Math.max(0, 1 - Math.abs(y - 6) / 4)
    line(`M${offset - w + 45 * bite} ${37 + y * 8} h${Math.max(0.1, 2 * w - 45 * bite)}`, cream, 6)
  }
  for (let i = 0; i < 6; i++) line(`M${i % 2 ? 74 : -150} ${i * 26 - 12} q30 -6 65 0`, water, 2)
  const turn = ease(t, 0.38, 0.65)
  const x = -244 + 189 * ease(t, 0.04, 0.45) + 310 * ease(t, 0.46, 0.96)
  at(x, 82 - 75 * Math.sin(Math.PI * turn), -0.9 * Math.sin(tau * turn), () => {
    at(-49, 0, 0.42 * Math.sin(t * 36), () => path('M0 0 Q-18 -22 -50 -19 L-35 0 L-50 19 Q-18 22 0 0', red))
    path('M-62 0 C15 -70 74 0 18 18 Q-10 30 -62 0', cream, night)
    path('M-39 -12 Q-10 -30 2 -21 Q-17 -7 -6 18Z M13 -13 Q24 -11 24 -4 Q8 2 13 -13', red)
    path('M5 9 Q-3 37 -25 34 L-13 12', red)
    oval(26, 0, 3, 3, night)
    if (t > 0.415) oval(47, 1, 13, 13, '#ffda75')
  })
}

const cairn: Scene = ({ oval, at, path, line }, [dark, mint, sun], t) => {
  oval(-66, -70, 77, 77, sun)
  path('M-210 89 Q-98 30 0 78 T210 45 V210 H-210Z', mint)
  oval(0, 114, 99, 11, '#17203b44')
  for (let i = 0; i < 4; i++) {
    const land = ease(t, 0.04 + i * 0.1, 0.22 + i * 0.1)
    const rock = Math.sin(26 * t + i) * 0.09 * (1 - ease(t, 0.45, 0.78))
    at(i % 2 ? 9 : -7, 95 - i * 38 - 340 * (1 - land), rock, () => {
      oval(0, 0, 83 - i * 15, 20, i % 2 ? mint : dark, ink)
      line('M-18 -11 Q0 -16 18 -12', cream, 2)
    })
  }
  const drift = 1 - ease(t, 0.35, 0.8)
  at(7 + drift * 92 * Math.sin(15 * t), -39 - 185 * drift, 0.5 + drift * Math.sin(22 * t), () => {
    path('M0 0 Q-50 -47 25 -94 Q40 -32 0 0', cream)
    line('M0 0 Q-6 -41 20 -81 M1 -36 l-10 -15 M4 -48 l16 -11', dark, 2)
  })
}

const incense: Scene = ({ ctx, oval, line, path, box }, [dark, mist, sun], t) => {
  oval(67, -65, 54, 54, sun)
  const spread = ease(t, 0.2, 0.82)
  for (let i = 2; i >= 0; i--) {
    const ridge = `M-215 60 Q-120 ${-194 + i * 35} -44 6 Q-6 77 55 ${-54 + i * 23} Q104 -129 217 63 V210 H-215Z`
    ctx.save()
    ctx.translate(0, 55 - i * 35)
    ctx.globalAlpha *= 0.22 + 0.7 * spread
    ctx.beginPath()
    ctx.rect(-220, -200, 440 * spread, 420)
    ctx.clip()
    path(ridge, i % 2 ? mist : dark, cream, 2)
    ctx.restore()
  }
  box(-80, 126, 160, 11, 5, sun)
  line('M0 126 L-27 35', cream, 4)
  oval(-27, 35, 5, 5, '#ff7958')
  ctx.setLineDash([500 * ease(t, 0.03, 0.52), 600])
  line(`M-27 32 C${-92 + 18 * Math.sin(16 * t)} -19 85 -58 -33 -91 S-78 -167 -14 -230`, cream, 3)
}

function sky({ star }: Brushes, t: number) {
  for (let i = 0; i < 28; i++)
    star(((i * 137) % 390) - 190, ((i * 53) % 339) - 170, 4 + 2 * Math.sin(i + t * 18), cream)
}

const saucer: Scene = (art, colors, t) => {
  const { at, oval, box, line, path } = art
  const [, beam, pink] = colors
  sky(art, t)
  path('M-210 122 Q-90 72 210 116 V210 H-210Z', '#408578')
  const fly = -310 * (1 - ease(t, 0, 0.26)) + 320 * ease(t, 0.72, 1)
  const lift = ease(t, 0.34, 0.7)
  if (t > 0.22 && t < 0.75) path('M-24 -71 L-84 122 Q0 143 84 122 L24 -71', beam + '70')
  at(
    0,
    77 - 168 * lift,
    -lift * 0.9,
    () => {
      for (const x of [-31, 24]) line(`M${x} 2 v30`, cream, 12)
      box(-55, -28, 100, 56, 24, cream, ink)
      oval(-21, -6, 20, 20, ink)
      line('M-53 -9 q-12 5 -11 24', cream, 4)
      path('M22 -43 l-12 -19 25 13 M61 -42 l13 -18 -3 24', cream, ink)
      box(16, -49, 57, 51, 17, cream, ink)
      for (const x of [31, 57]) oval(x, -30, 4, 5, ink)
      oval(44, -7, 31, 14, pink, ink)
      for (const x of [33, 55]) oval(x, -7, 3, 3, ink)
    },
    1 - lift,
  )
  at(fly, -88 + 5 * Math.sin(19 * t), (-0.14 * fly) / 310, () => {
    oval(0, -12, 45, 46, beam, ink)
    oval(0, -19, 23, 25, '#97e680', ink)
    for (const x of [-9, 9]) oval(x, -22, 6, 8, ink)
    oval(0, 2, 89, 22, pink, ink)
    for (let i = -3; i <= 3; i++) oval(i * 22, 6 - i * i * 0.7, 6, 6, cream)
  })
}

const snail: Scene = ({ line, at, oval, path, box }, [dark, green, orange], t) => {
  box(-210, 64, 420, 150, 0, green)
  const x = -183 + 256 * ease(t, 0, 0.9)
  const snap = ease(t, 0.5, 0.68)
  line('M46 -81 V48', cream, 6)
  oval(46, -81, 7, 7, orange)
  at(x, 49, 0, () => {
    path('M-91 13 Q-31 3 3 -25 Q30 -39 38 -77 Q68 -98 68 -44 L64 2 Q63 24 -91 13', green, ink)
    oval(0, -32, 51, 51, orange, ink)
    at(0, -32, t * 2, () => line('M-36 7 C-45 -46 33 -48 33 -6 C33 32 -18 31 -18 3 Q-14 -17 6 -6', dark, 6))
    for (const offset of [41, 65]) {
      const eye = -105 + 5 * Math.sin(t * 19 + offset)
      line(`M${offset} -57 V${eye}`, green, 7)
      oval(offset, eye, 12, 13, cream, ink)
      oval(offset + 5, eye, 5, 6, ink)
    }
    line('M50 -51 q5 9 13 1', ink)
  })
  line('M46 1 V96', cream, 7)
  oval(46, 0, 7, 7, orange)
  for (const side of [-1, 1]) {
    const anchor = side > 0 ? 0 : -81
    const end = -39 + side * 41 * snap
    line(
      `M46 ${anchor} Q${46 + snap * 39} ${anchor + side * 14} ${Math.max(46, Math.min(96, x + 72)) + snap * 38} ${end}`,
      '#ff5261',
      9,
    )
  }
  for (let i = 0; i < 24; i++) {
    const u = ease(t, 0.51, 0.94)
    at(
      46 + u * 151 * Math.sin(i * 13),
      -39 + u * ((i % 7) * 34 - 230) + 200 * u * u,
      i + 16 * u,
      () => box(-3, -6, 6, 12, 1, i % 2 ? cream : orange),
      Math.sin(u * Math.PI),
    )
  }
}

const toaster: Scene = ({ at, oval, box, line }, [dark, pink, yellow], t) => {
  const pop = ease(t, 0.33, 0.49)
  const y = 68 - 166 * pop + 32 * ease(t, 0.49, 0.62)
  at(
    0,
    y,
    0,
    () => {
      for (let i = 0; i < 12; i++) at(0, 0, t * 2 + (i * tau) / 12, () => line('M0 64 v14', yellow, 7))
      oval(0, 0, 53, 53, yellow, ink)
      for (const x of [-21, 21]) line(`M${x - 8} 0 q8 -15 16 0`, dark, 4)
      line('M-9 13 q9 10 18 0', dark, 4)
    },
    pop,
  )
  at(Math.sin(130 * t) * 6 * (1 - pop), 22, 0, () => {
    for (const x of [-78, 48]) box(x, 94, 30, 19, 6, ink)
    box(-95, -9, 190, 113, 26, pink, ink, 5)
    box(-72, 1, 144, 10, 5, ink)
    box(-95, 68, 190, 13, 3, '#ffffff55')
    line('M60 26 v38', dark, 7)
    box(45, 56 - pop * 37, 30, 13, 6, cream, ink)
    oval(-52, 45, 18, 18, cream, ink)
    line('M-52 45 l8 -8', dark, 4)
  })
}

const crab: Scene = ({ line, path, oval, at, box }, [dark, foam, red], t) => {
  path('M-220 99 Q-100 45 210 97 V200 H-220Z', foam)
  const cut = ease(t, 0.49, 0.7)
  const shut = ease(t, 0.4, 0.5) - ease(t, 0.55, 0.7)
  at(59, -64 - 243 * cut, 0, () => {
    line('M0 -30 V64', cream, 4)
    oval(0, -38, 51, 61, '#ffcf63')
    line('M-31 -44 Q-29 -67 -12 -75', cream, 6)
  })
  line(`M59 0 q${43 * cut} 33 ${112 * cut} ${52 + 135 * cut}`, cream, 4)
  at(-260 * (1 - ease(t, 0, 0.38)), 70, 0, () => {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) line(`M${side * 34} ${i * 12} l${side * (58 - i * 12)} ${i * 6 - 5} v19`, red, 8)
      line(`M${side * 42} -4 l${side * 17} -44`, red, 13)
      at(side * 59, -70, side === 1 ? 0 : -0.55, () => {
        oval(0, 14, 25, 17, red, ink)
        for (const dir of [-1, 1])
          at(0, 13, dir * (0.72 - 0.62 * shut), () => path('M0 0 Q-23 -15 0 -47 Q19 -20 0 0', red, ink))
      })
      oval(side * 18, -32, 12, 17, cream, ink)
      oval(side * 18 + 3, -36, 5, 7, ink)
    }
    oval(0, 0, 56, 34, red, ink)
    line('M-12 -6 Q0 8 12 -6', dark, 4)
  })
  for (let i = 0; i < 5; i++) at(59, 0, (i * tau) / 5, () => box(-2, 32, 4, 19, 2, cream), Math.sin(cut * Math.PI))
}

const volcano: Scene = (art, [dark, lilac, lava], t) => {
  const { at, oval, path, line } = art
  sky(art, t)
  const rumble = 1 - ease(t, 0.29, 0.44)
  const breath = Math.sin(t * 18) * 9 * (1 - rumble)
  at(8 * rumble * Math.sin(120 * t), breath, 0, () => {
    path('M-198 164 Q-93 59 -61 -34 H61 Q96 68 198 164 L0 264Z', '#716195', ink)
    path('M-61 -34 Q0 -53 61 -34 L74 -4 Q45 -22 40 5 Q32 25 18 -4 Q9 -23 -8 -7 Q-27 11 -35 -10 L-71 -6Z', lava)
    oval(0, -33, 54, 7, dark)
    for (const x of [-43, 43]) line(`M${x - 13} 35 q13 ${15 - 28 * rumble} 26 0`, ink, 6)
    oval(0, 67, 11, 14 + breath, ink)
  })
  for (let i = 0; i < 3; i++) {
    const u = ease(t, 0.3 + i * 0.13, 0.78 + i * 0.13)
    at(82 * u, -37 - 145 * u, -u * 0.38, () => line('M-13 -15 H13 L-13 15 H13', lilac, 8), 1.5 * Math.sin(Math.PI * u))
  }
}

const rail: Scene = (art, [dark, blue, red], t) => {
  const { ctx, oval, at, box, line } = art
  sky(art, t)
  for (const side of [1, -1]) {
    at(0, side * 73, side === 1 ? 0 : Math.PI, () => {
      const distance = 900 * t - (side === 1 ? 0 : 284)
      for (const x of [-142, 142]) oval(x, 0, 18, 66, ink, blue, 6)
      line('M-142 39 H142', cream, 5)
      ctx.beginPath()
      ctx.rect(-142, -90, 284, 140)
      ctx.clip()
      for (let i = 0; i < 4; i++) {
        at(distance - 226 - i * 81, 0, 0, () => {
          box(-39, -20, 76, 44, 8, i ? blue : red, ink)
          if (!i) {
            box(-35, -45, 39, 45, 2, red, ink)
            box(15, -36, 14, 21, 1, red, ink)
            box(-27, -37, 22, 20, 2, cream)
            oval(33, 1, 7, 8, cream)
          } else {
            for (let j = -1; j <= 1; j++) box(-8 + j * 22, -11, 16, 20, 3, dark)
          }
          for (const x of [-23, 23]) {
            oval(x, 25, 13, 13, ink, cream)
            at(x, 25, distance / 13, () => line('M0 0 v8', red, 4))
          }
        })
      }
    })
  }
}

const whale: Scene = (art, [night, blue, gold], t) => {
  const { path, at, oval, star, line } = art
  for (let i = 0; i < 33; i++) {
    const u = ease(t, 0.23 + (i % 8) * 0.05, 0.64 + (i % 8) * 0.05)
    star(-125 + ((i * 67) % 250), 5 + u * u * 186, Math.sin(u * Math.PI) * (6 + (i % 6)), gold)
  }
  at(264 - 520 * t, -31 + 13 * Math.cos(t * 13), -0.09, () => {
    at(-91, -15, 0.32 * Math.sin(t * 18), () => {
      path('M8 14 Q-9 -41 -55 -37 Q-52 -8 -25 -6 Q-66 5 -65 31 Q-15 43 8 14', blue, night)
    })
    path('M-105 -10 C-44 21 -81 -79 45 -72 C141 -67 145 57 31 64 Q-71 71 -105 -10', blue, night)
    path('M-68 35 Q44 54 111 3 C95 64 -6 92 -68 35', cream, night)
    oval(64, -12, 6, 7, night)
    path('M16 9 Q-1 52 -48 29', '#5093be', night)
    for (const side of [-1, 1]) line(`M24 -73 q${8 * side} ${-44 + 7 * Math.sin(t * 28)} ${35 * side} -26`, cream, 6)
  })
}

const iris: Scene = (art, [dark, mint, pink], t) => {
  const { ctx, path, at, oval } = art
  const open = ease(t, 0.03, 0.21) - ease(t, 0.31, 0.41) + ease(t, 0.41, 0.54) - ease(t, 0.79, 0.95)
  const lid = 171 * open
  const shape = `M-178 0 Q0 ${-lid} 178 0 Q0 ${lid} -178 0`
  path(shape, t < 0.41 ? cream : ink, mint, 6)
  ctx.clip(new Path2D(shape))
  if (t < 0.41) {
    at(-64 + 106 * ease(t, 0.16, 0.29), 0, 0, () => {
      oval(0, 0, 79, 79, mint)
      oval(0, 0, 50, 50, dark)
      oval(23, -25, 15, 15, cream)
    })
    return
  }
  sky(art, t)
  oval(0, 0, 24, 24, '#ffce78')
  for (let i = 1; i <= 3; i++) {
    const a = (t * 17) / i + i
    at(0, 0, i * 0.38 - 0.84, () => {
      oval(0, 0, i * 45, i * 21, '', cream, 1)
      oval(45 * i * Math.cos(a), 21 * i * Math.sin(a), i * 5, i * 5, i % 2 ? pink : mint)
    })
  }
}

const hourglass: Scene = ({ at, ctx, path, box, line, oval }, [dark, green, sand], t) => {
  const outline = 'M-85 -135 Q-85 -38 -6 0 Q-85 38 -85 135 H85 Q85 38 6 0 Q85 -38 85 -135Z'
  path(outline, '#ffffff19', cream, 4)
  for (const y of [-147, 135]) box(-107, y, 214, 13, 6, sand)
  ctx.clip(new Path2D(outline))
  const fall = ease(t, 0.08, 0.43)
  box(-88, -91 * (1 - fall), 176, 91 * (1 - fall), 0, sand)
  path(`M-92 136 L0 ${130 - fall * 34} L92 136Z`, sand)
  for (let i = 0; i < 23; i++) {
    const u = ease(t, i * 0.017, 0.14 + i * 0.017)
    oval(0, 3 + 100 * u, 3, 3, sand)
  }
  const grow = ease(t, 0.47, 0.82)
  line(`M0 105 Q-8 85 0 ${102 - grow * 79}`, green, 5)
  for (let i = 0; i < 5; i++) {
    const side = i % 2 ? 1 : -1
    at(
      -3,
      89 - i * 14,
      side * 0.91,
      () => {
        path('M0 0 Q-29 -25 0 -52 Q29 -25 0 0', i % 2 ? cream : green, dark)
        line('M0 0 V-34', dark, 2)
      },
      (1 - 0.14 * i) * ease(t, 0.51 + i * 0.06, 0.68 + i * 0.06),
    )
  }
}

const zipper: Scene = (art, [night, blue, sun], t) => {
  const { ctx, at, line, box, path, oval } = art
  sky(art, t)
  const y = 213 - 453 * ease(t, 0.11, 0.86)
  ctx.save()
  const slit = `M0 ${y} L-228 -218 H228Z`
  path(slit, blue)
  ctx.clip(new Path2D(slit))
  oval(0, -60, 74, 74, sun)
  path('M-220 44 L-34 -34 L27 9 L105 -42 L208 53 V201 H-220Z', '#46838c')
  ctx.restore()
  for (const side of [-1, 1]) {
    line(`M${side * 228} -218 L0 ${y} V220`, ink, 14)
    for (let i = 0; i < 32; i++) {
      const row = 210 - i * 14 + side * 3
      const offset = Math.max(0, ((y - row) * 228) / Math.max(1, y + 218))
      box(side * (4 + offset) - 9, row, 18, 6, 2, cream)
    }
  }
  at(0, y, 0, () => {
    box(-23, -18, 46, 46, 11, sun, night)
    at(0, 0, 0.32 * Math.sin(22 * t), () => {
      box(-12, 0, 24, 61, 8, sun, night)
      box(-5, 32, 10, 20, 4, night)
    })
  })
}

export const scenes = new Map<string, Scene>(
  Object.entries({
    lotus,
    sand,
    koi,
    cairn,
    incense,
    saucer,
    snail,
    toaster,
    crab,
    volcano,
    rail,
    whale,
    iris,
    hourglass,
    zipper,
  }),
)
