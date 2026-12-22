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

const tuck: Scene = (art, [night, blue, peach], t) => {
  const { ctx, at, oval, box, line, path } = art
  sky(art, t)
  const pull = ease(t, 0.16, 0.5) - 0.12 * ease(t, 0.52, 0.6)
  const asleep = ease(t, 0.5, 0.6)
  const breath = 3 * Math.sin(t * 20) * asleep
  at(0, 6, -0.06, () => box(-124, -62, 248, 118, 38, cream, ink))
  at(0, -34 + 16 * asleep, 0.11 * asleep, () => {
    oval(0, 0, 76, 76, '#ffe6a0', ink)
    for (const [x, y, r] of [[-49, 24, 9], [46, -8, 7], [30, 43, 11]]) oval(x, y, r, r, '#f1cd7c')
    for (const x of [-25, 25]) {
      const open = 9 * (1 - asleep) * (Math.abs(t - 0.36) < 0.012 ? 0.1 : 1)
      if (asleep < 0.8) oval(x, 0, 6, Math.max(1, open), ink)
      else line(`M${x - 10} 0 q10 9 20 0`, ink, 4)
    }
    oval(0, 21, 5 + 4 * Math.sin(Math.PI * ease(t, 0.38, 0.52)), 3 + 9 * Math.sin(Math.PI * ease(t, 0.38, 0.52)), ink)
    path('M-72 -30 Q-46 -104 24 -112 Q84 -108 104 -46 Q74 -74 58 -50 Q-4 -66 -72 -30Z', blue, ink)
    line('M-70 -31 Q-4 -66 60 -48', cream, 15)
    oval(105, -40 + breath, 14, 14, cream, ink)
  })
  const y = 205 - 172 * pull - breath
  const quilt = `M-215 ${y + 16} Q-105 ${y - 20} 0 ${y} T215 ${y - 12} V230 H-215Z`
  path(quilt, peach)
  ctx.save()
  ctx.clip(new Path2D(quilt))
  for (let i = 0; i < 40; i++) {
    const x = (i % 8) * 54 - 216
    const row = y - 30 + Math.floor(i / 8) * 54
    box(x, row, 54, 54, 0, [peach, blue, '#f27f7b', '#7ccab0'][(i + 2 * Math.floor(i / 8)) % 4])
    ctx.setLineDash([6, 7])
    line(`M${x} ${row} h54 M${x} ${row} v54`, cream, 2)
    ctx.setLineDash([])
  }
  ctx.restore()
  line(quilt, night, 4)
  for (const side of [-1, 1]) oval(side * 58, y + side * -5, 17, 13, '#ffe6a0', ink)
  for (let i = 0; i < 3; i++) {
    const u = ease(t, 0.58 + i * 0.07, 0.8 + i * 0.07)
    at(86 + 55 * u, -88 - 66 * u, 0.2, () => line('M-9 -10 H9 L-9 10 H9', cream, 6), 1.3 * Math.sin(Math.PI * u))
  }
}

const octopus: Scene = ({ at, oval, box, line, path, star }, [, coral, sun], t) => {
  for (let i = 0; i < 12; i++) {
    const rise = (i * 0.37 + t * 0.9) % 1
    oval(((i * 97) % 340) - 170, 190 - 380 * rise, 3 + (i % 4), 3 + (i % 4), '', '#ffffff55', 2)
  }
  const boxes = [[112, -118], [154, -48], [154, 28], [110, 100]]
  const reach = ease(t, 0.1, 0.3)
  const cheer = ease(t, 0.58, 0.7)
  const bob = 5 * Math.sin(t * 22)
  for (let i = 0; i < 8; i++) {
    const side = i % 2 ? 1 : -1
    const [bx, by] = boxes[i >> 1]
    const done = ease(t, 0.34 + i * 0.022, 0.4 + i * 0.022)
    at(side * bx, by, side * 0.05, () => {
      box(-22, -22, 44, 44, 9, done > 0 ? '#75dbaf' : cream, ink)
      if (done > 0) at(0, 0, 0, () => line('M-11 1 L-3 10 L13 -10', ink, 6), done)
    }, 1 + 0.25 * Math.sin(Math.PI * done))
  }
  for (let i = 7; i >= 0; i--) {
    const side = i % 2 ? 1 : -1
    const row = i >> 1
    const [bx, by] = boxes[row]
    const wave = 10 * Math.sin(t * 38 + i * 1.7)
    const rootX = side * (12 + row * 8)
    const restX = side * (62 + row * 9)
    const heldX = side * (bx - 25)
    const cheerX = side * (52 + row * 18) + wave
    const cheerY = -112 + row * 42
    const tipX = restX + (heldX - restX) * reach + (cheerX - heldX) * cheer
    const tipY = 116 + (by + 6 - 116) * reach + (cheerY - by - 6) * cheer
    const midX = side * (72 + row * 8) + wave * 0.5
    const midY = 82 + (row - 1) * 14 - 24 * cheer
    const arm = `M${rootX} ${50 + bob} Q${midX} ${midY} ${tipX} ${tipY}`
    line(arm, ink, 20)
    line(arm, coral, 14)
    for (const u of [0.55, 0.72, 0.88]) {
      const v = 1 - u
      oval(v * v * rootX + 2 * v * u * midX + u * u * tipX, v * v * (50 + bob) + 2 * v * u * midY + u * u * tipY, 3, 3, '#ffd3c4')
    }
  }
  at(0, bob, 0.06 * Math.sin(t * 30) * cheer, () => {
    path('M-48 58 Q-31 36 -46 12 C-84 -62 -40 -96 0 -96 C40 -96 84 -62 46 12 Q31 36 48 58 Q0 78 -48 58', coral, ink)
    for (const [x, y, r] of [[-31, -62, 8], [-15, -77, 5], [35, -55, 6]]) oval(x, y, r, r, '#ffa78f')
    for (const x of [-20, 20]) {
      if (cheer > 0.5) line(`M${x - 11} -8 q11 -17 22 0`, ink, 5)
      else {
        oval(x, -11, 15, 17, cream, ink)
        oval(x + 7 * Math.sin(t * 44), -10, 6, 8, ink)
      }
    }
    if (cheer > 0.5) path('M-12 16 H12 Q9 34 0 34 Q-9 34 -12 16', ink)
    else line('M-7 22 H7', ink, 4)
  })
  for (let i = 0; i < 10; i++) {
    const u = ease(t, 0.6 + (i % 3) * 0.03, 0.88)
    const a = (i * tau) / 10
    star((95 + 95 * u) * Math.cos(a), (95 + 95 * u) * Math.sin(a), 14 * Math.sin(Math.PI * u), i % 2 ? sun : cream)
  }
}

const dolls: Scene = ({ ctx, at, oval, path, line, box }, [plum, teal, gold], t) => {
  box(-210, 118, 420, 100, 0, '#8d4a5f')
  for (let i = -4; i < 5; i++) at(i * 48, 118, 0, () => path('M-24 0 H24 L0 24Z', i % 2 ? gold : cream))
  const coats = [gold, '#f0716b', teal, '#e2557b']
  const sizes = [0.4, 0.6, 0.82, 1.08]
  const homes = [-154, -102, -28, 78]
  // Clip at the waist so a smaller doll can drop behind the lower half.
  const half = (i: number, top: boolean, happy = false) => {
    ctx.save()
    ctx.beginPath()
    ctx.rect(-90, top ? -230 : -84, 180, top ? 146 : 100)
    ctx.clip()
    path('M-44 0 C-82 -42 -58 -92 -42 -112 C-62 -196 62 -196 42 -112 C58 -92 82 -42 44 0Z', coats[i], ink, 4)
    oval(0, -132, 33, 32, '#ffe2c4', ink)
    path('M-33 -134 Q-28 -168 0 -166 Q28 -168 33 -134 Q17 -140 0 -157 Q-17 -140 -33 -134', '#603a3a')
    for (const x of [-12, 12]) {
      if (happy) line(`M${x - 6} -131 q6 -8 12 0`, ink, 3)
      else oval(x, -131, 3, 4, ink)
      oval(x * 1.6, -121, 5, 4, '#f49a8c')
    }
    line('M-6 -117 q6 6 12 0', ink, 3)
    path('M0 -99 L-15 -107 V-90Z M0 -99 L15 -107 V-90Z', cream, ink, 2)
    path('M-35 -4 Q-51 -70 0 -76 Q51 -70 35 -4Z', cream)
    for (let j = 0; j < 5; j++) at(0, -38, (j * tau) / 5, () => oval(0, -13, 8, 11, coats[i]))
    oval(0, -38, 7, 7, gold)
    line('M-54 -84 H54', ink, 5)
    ctx.restore()
  }
  let held = 0
  for (let i = 1; i < 4; i++) if (t >= 0.09 + i * 0.17) held = i
  const center = ease(t, 0.65, 0.76)
  for (let i = 3; i > held; i--) {
    const start = 0.09 + (i - 1) * 0.17
    const next = i === held + 1
    const lift = next ? ease(t, start, start + 0.05) - ease(t, start + 0.12, start + 0.165) : 0
    const hop = next ? ease(t, start + 0.025, start + 0.13) : 0
    if (next) {
      const x = homes[i - 1] + (homes[i] - homes[i - 1]) * hop
      const y = 130 - (105 * sizes[i] + 40) * Math.sin(Math.PI * hop)
      if (hop < 1) at(x, y, 0.2 * Math.sin(tau * hop), () => { half(i - 1, false); half(i - 1, true) }, sizes[i - 1])
    }
    at(homes[i], 130, 0, () => {
      half(i, false)
      at(0, -104 * lift, 0.14 * lift, () => half(i, true))
    }, sizes[i])
  }
  if (held === 3) {
    const wobble = 0.12 * Math.sin(t * 52) * (1 - ease(t, 0.62, 0.84))
    at(homes[3] * (1 - center), 130, wobble, () => { half(3, false, true); half(3, true, true) }, 1.08 + 0.17 * center)
  }
  for (let i = 0; i < 5; i++) {
    const u = ease(t, 0.7 + i * 0.02, 0.9 + i * 0.02)
    const side = i % 2 ? 1 : -1
    at(side * (78 + i * 13), 10 - i * 22 - 48 * u, side * 0.2, () =>
      path('M0 9 C-24 -8 -9 -21 0 -9 C9 -21 24 -8 0 9', '#ff8b92', plum), 1.3 * Math.sin(Math.PI * u))
  }
}

const globe: Scene = ({ ctx, at, oval, box, line, path }, [dusk, ice, amber], t) => {
  path('M-210 126 Q0 102 210 126 V210 H-210Z', '#7a4a4d')
  oval(0, 144, 104, 12, '#17203b55')
  const shake = ease(t, 0.09, 0.15) * (1 - ease(t, 0.31, 0.4))
  const glow = ease(t, 0.63, 0.72)
  at(24 * shake * Math.sin(t * 125), -13 * shake, 0.2 * shake * Math.sin(t * 125 + 0.6), () => {
    path('M-73 80 H73 L93 139 Q0 153 -93 139Z', amber, ink, 4)
    box(-29, 101, 58, 22, 6, cream, ink)
    line('M-14 112 L-4 117 L14 106', dusk, 4)
    oval(0, -24, 124, 124, '#254f79', cream, 5)
    ctx.save()
    ctx.beginPath()
    ctx.arc(0, -24, 121, 0, tau)
    ctx.clip()
    path('M-130 51 Q-34 21 130 49 V110 H-130Z', cream)
    for (const [x, y, s] of [[-73, 53, 1], [78, 52, 1.12], [51, 45, 0.7]]) {
      at(x, y, 0, () => {
        box(-5, -10, 10, 16, 1, '#79503f')
        for (let i = 0; i < 3; i++) path(`M${-29 + i * 6} ${-8 - i * 20} L0 ${-49 - i * 17} L${29 - i * 6} ${-8 - i * 20}Z`, '#36806f', ink, 2)
      }, s)
    }
    for (let i = 0; i < 4; i++) {
      const u = (t * 2.1 + i / 4) % 1
      oval(19 + 13 * Math.sin(u * 6), -44 - 62 * u, 4 + 8 * u, 4 + 7 * u, `rgba(255,244,219,${0.6 * glow * (1 - u)})`)
    }
    box(11, -39, 15, 33, 1, '#a75751', ink)
    box(-38, -9, 72, 61, 2, '#d9745e', ink)
    path('M-50 -5 L-2 -47 L46 -5Z', '#793f50', ink)
    line('M-43 -11 L-2 -46 L39 -11', cream, 8)
    if (glow) oval(-16, 15, 35 * glow, 35 * glow, '#ffd26f40')
    box(-28, 4, 24, 23, 2, glow > 0.4 ? '#ffd86f' : dusk, ink)
    line('M-16 4 v23 M-28 15 h24', ink, 2)
    box(7, 13, 18, 38, 2, dusk, ink)
    const stirred = ease(t, 0.1, 0.22)
    for (let i = 0; i < 95; i++) {
      const loose = stirred - ease(t, 0.36 + (i % 17) * 0.012, 0.62 + (i % 17) * 0.015)
      const restX = ((i * 71) % 222) - 111
      const r = 112 * Math.sqrt(((i * 37) % 95) / 95)
      const a = i * 2.4 + t * (9 + (i % 5))
      const x = restX + (r * Math.cos(a) - restX) * loose
      const y = 57 + (i % 4) * 5 + (r * Math.sin(a) - 81 - (i % 4) * 5) * loose
      oval(x, y, 2 + (i % 3), 2 + (i % 3), '#ffffff')
    }
    ctx.restore()
    line('M-91 -73 Q-75 -105 -43 -117', ice, 9)
    oval(-99, -52, 5, 6, ice)
  })
}

const domino: Scene = (art, [night, day, red], t) => {
  const { ctx, at, oval, box, line } = art
  const dark = ease(t, 0.625, 0.66)
  sky(art, t)
  if (dark < 1) {
    ctx.save()
    ctx.globalAlpha *= 1 - dark
    oval(0, 0, 198, 198, day)
    ctx.restore()
  }
  at(-62, -82, 0, () => {
    if (dark < 1) for (let i = 0; i < 12; i++) at(0, 0, t + (i * tau) / 12, () => line(`M0 ${59} v15`, '#ffd05f', 7), 1 - dark)
    oval(0, 0, 49, 49, dark > 0.5 ? cream : '#ffd05f', ink)
    if (dark > 0.5) for (const [x, y, r] of [[-22, 23, 7], [25, -20, 9], [28, 17, 5]]) oval(x, y, r, r, '#d8cdbb')
    for (const x of [-16, 16]) {
      if (dark > 0.5) line(`M${x - 7} -2 q7 7 14 0`, ink, 4)
      else oval(x, -3, 4, 6, ink)
    }
    if (dark > 0.5) line('M-5 15 h10', ink, 4)
    else line('M-12 12 q12 13 24 0', ink, 4)
  })
  box(-210, 92, 420, 130, 0, dark > 0.5 ? '#35548a' : '#54a48d')
  const press = ease(t, 0.6, 0.63)
  box(121, 53 + 13 * press, 48, 28, 9, red, ink)
  box(111, 70, 68, 24, 5, cream, ink)
  // Same spacing-to-height ratio throughout, so every tile rests flush on the next.
  let height = 20
  let foot = -168
  for (let i = 0; i < 7; i++) {
    const start = 0.13 + i * 0.06
    const u = Math.min(1, Math.max(0, (t - start) / 0.11))
    const settle = i === 6 ? 1.2 : 1.16
    at(foot, 92, settle * u * u, () => {
      const w = height * 0.2
      box(-w, -height, w, height, Math.min(5, height * 0.05), i % 2 ? cream : '#ffb2a1', ink, 1.5 + height * 0.018)
      line(`M${-w} ${-height / 2} H0`, ink, 1 + height * 0.012)
      for (const y of [-0.75, -0.25]) oval(-w / 2, y * height, height * 0.035, height * 0.035, ink)
    })
    height *= 1.36
    foot += height * 0.5
  }
}

type Curve = readonly [number, number, number, number, number, number]
const yarnStart = [-52, 108] as const
const yarnCurves: readonly Curve[] = [
  [0, 112, 60, 108, 104, 108],
  [190, 108, 178, 36, 120, 16],
  [92, 6, 66, -20, 48, -50],
  [14, -128, -82, -124, -72, -58],
  [-64, 2, 10, -24, 48, -50],
  [82, -128, 174, -124, 166, -58],
  [158, 2, 86, -24, 48, -50],
  [32, -20, 28, 12, 2, 32],
]

const yarn: Scene = ({ at, oval, path, line }, [wall, pink, fur], t) => {
  path('M-210 112 H210 V210 H-210Z', '#d99a70')
  const run = 8 * ease(t, 0.2, 0.7)
  let trail = `M${yarnStart[0]} ${yarnStart[1]}`
  let [x, y]: readonly number[] = yarnStart
  yarnCurves.forEach(([ax, ay, bx, by, cx, cy], i) => {
    if (run <= i) return
    const [sx, sy] = [x, y]
    const end = Math.min(1, run - i)
    for (let j = 1; j <= 24; j++) {
      const u = (end * j) / 24
      const v = 1 - u
      x = v ** 3 * sx + 3 * v * v * u * ax + 3 * v * u * u * bx + u ** 3 * cx
      y = v ** 3 * sy + 3 * v * v * u * ay + 3 * v * u * u * by + u ** 3 * cy
      trail += ` L${x} ${y}`
    }
  })
  const tied = ease(t, 0.69, 0.77)
  if (run) {
    line(trail, wall, 13)
    line(trail, pink, 8)
  }
  if (tied) at(48, -50, 0, () => oval(0, 0, 15, 13, pink, wall), tied)
  const bat = Math.sin(Math.PI * ease(t, 0.13, 0.26))
  const watch = Math.atan2(y - 20, x + 100)
  const glee = ease(t, 0.72, 0.8)
  const tail = 13 * Math.sin(t * 24)
  at(-108, 116, 0, () => {
    line(`M-22 -10 C-76 0 -66 -44 ${-58 + tail} -72`, ink, 19)
    line(`M-22 -10 C-76 0 -66 -44 ${-58 + tail} -72`, fur, 13)
    path('M-35 0 C-45 -52 -22 -76 8 -73 C35 -65 35 -24 32 0Z', fur, ink)
    path('M6 -2 C-3 -35 10 -52 23 -50 Q32 -24 28 -2Z', cream)
    for (const px of [-20, 9]) oval(px, -3, 16, 9, cream, ink)
    at(24, -39, -1.25 * bat, () => {
      line('M0 0 L10 33', ink, 19)
      line('M0 0 L10 33', fur, 13)
      oval(11, 35, 10, 9, cream, ink)
    })
    at(7, -91, 0.12 * Math.sin(watch) - 0.18 * glee, () => {
      path('M-37 -10 L-39 -51 L-12 -34 Q0 -38 12 -34 L39 -51 L37 -10 C48 42 -48 42 -37 -10', fur, ink)
      path('M-31 -27 L-32 -40 L-20 -31Z M31 -27 L32 -40 L20 -31Z', pink)
      line('M-8 -33 v10 M0 -34 v13 M8 -33 v10', ink, 3)
      for (const ex of [-17, 17]) {
        if (glee > 0.5) line(`M${ex - 8} -3 q8 -10 16 0`, ink, 4)
        else {
          oval(ex, -4, 10, 11, cream, ink)
          oval(ex + 4 * Math.cos(watch), -4 + 5 * Math.sin(watch), 5, 7, ink)
        }
      }
      path('M-5 8 H5 L0 13Z', pink, ink, 2)
      line('M0 13 q-5 7 -10 2 M0 13 q5 7 10 2 M-26 9 l-23 -3 M-26 14 l-22 4 M26 9 l23 -3 M26 14 l22 4', ink, 2)
    })
  })
  const left = 1 - ease(t, 0.22, 0.7)
  if (left > 0.02) {
    at(x + 23 * left, y - 20 * left, run * 3, () => {
      oval(0, 0, 27, 27, pink, wall)
      line('M-22 -8 Q0 -26 21 -10 M-26 3 Q0 -14 26 3 M-20 15 Q0 -1 21 14 M-8 -24 Q-22 0 -7 24 M9 -24 Q24 0 8 24', '#a83e67', 3)
    }, left)
  }
}

const peel: Scene = (art, [night, day, sun], t) => {
  const { ctx, at, oval, path, line, box } = art
  const landscape = (daytime: boolean) => {
    oval(0, 0, 201, 201, daytime ? day : night)
    if (!daytime) sky(art, t)
    oval(-42, -62, 53, 53, daytime ? sun : cream, ink)
    if (daytime) {
      for (let i = 0; i < 12; i++) at(-42, -62, t + (i * tau) / 12, () => line('M0 64 v14', sun, 7))
      for (const [x, y] of [[88, -91], [-112, 2]]) path(`M${x - 38} ${y} q4 -24 25 -17 q15 -25 32 0 q22 -4 23 17Z`, cream)
    } else for (const [x, y, r] of [[-62, -42, 9], [-22, -82, 11], [-23, -40, 6]]) oval(x, y, r, r, '#d8cdbb')
    path('M-210 74 Q-98 -8 16 70 T210 48 V210 H-210Z', daytime ? '#77c391' : '#3d5a8c')
    path('M-210 128 Q-62 66 210 122 V210 H-210Z', daytime ? '#45a07c' : '#2c3f70')
    box(52, 62, 52, 43, 2, daytime ? '#ff8f73' : '#594778', ink)
    path('M43 66 L78 34 L113 66Z', daytime ? '#a14e57' : '#392d5c', ink)
    box(68, 76, 19, 18, 1, daytime ? '#477993' : '#ffd86f', ink)
  }
  landscape(false)
  const angle = 0.68
  const edge = 204 - 440 * ease(t, 0.13, 0.82)
  if (edge > -204) {
    // The fold is x = edge in this turned frame; the flap is the disc mirrored across it.
    ctx.save()
    ctx.rotate(angle)
    ctx.beginPath()
    ctx.rect(-220, -220, edge + 220, 440)
    ctx.rotate(-angle)
    ctx.clip()
    landscape(true)
    at(0, 0, angle, () => {
      oval(2 * edge - 12, 5, 203, 203, '#18223744')
      oval(2 * edge, 0, 200, 200, '#f6ead2', ink)
      for (const [offset, tint] of [[34, '#e4d3b6'], [19, '#d2bd9e'], [7, '#fffaf0']] as const)
        line(`M${edge - offset} -200 V200`, tint, 13)
    })
    ctx.restore()
  }
  const lead = 2 * edge - 214
  const back = ease(t, 0.66, 0.8)
  const x = back ? -260 + 218 * back : lead * Math.cos(angle)
  const y = back ? -150 + 88 * back : lead * Math.sin(angle)
  at(x, y + 7 * Math.sin(t * 60), 0, () => {
    const flap = 20 * Math.sin(t * 95)
    for (const side of [-1, 1])
      path(`M0 0 Q${side * 28} ${-34 - flap} ${side * 62} ${-18 - flap} Q${side * 50} -5 ${side * 48} ${13 - flap / 2} Q${side * 34} 2 ${side * 25} 15 Q${side * 14} 5 0 12Z`, '#75659e', ink)
    path('M-15 -13 L-14 -34 L-3 -22 H3 L14 -34 L15 -13Z', '#75659e', ink)
    oval(0, 0, 19, 22, '#75659e', ink)
    for (const eye of [-7, 7]) {
      oval(eye, -6, 5, 6, cream)
      oval(eye - 1, -6, 2, 3, ink)
    }
    path('M-5 6 h4 l-2 6Z M1 6 h4 l-2 6Z', cream)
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
    tuck,
    octopus,
    dolls,
    globe,
    domino,
    yarn,
    peel,
  }),
)
