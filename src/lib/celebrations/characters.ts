import { brushes, ease, tau, type Brushes } from './art'

const ink = '#24323d'
const gold = '#ffc54c'
const paper = '#fffdf2'

// Each planted foot moves back by half a stride while the body advances by that amount.
export function step(distance: number, stride: number, side: number) {
  const phase = (distance / stride + side / 2 + 1000) % 1
  return {
    x: stride * (phase < 0.5 ? 0.25 - phase : ease(phase, 0.5, 1) * 0.5 - 0.25),
    y: phase < 0.5 ? 0 : -14 * Math.sin(tau * (phase - 0.5)),
  }
}

export function drawCharacter(ctx: CanvasRenderingContext2D, recipe: string, width: number, height: number, t: number) {
  const scale = Math.min(1.15, width / 370, height / 350, Math.max(0.76, width / 950))
  ctx.translate(width / 2, height * 0.89)
  ctx.scale(scale, scale)
  const edge = width / (2 * scale) + 155
  const art = brushes(ctx)
  if (recipe === 'goose') goose(art, t, edge)
  else janitor(art, t, edge)
}

function goose({ ctx, oval, line, path, box, at }: Brushes, t: number, edge: number) {
  const x = -65 - edge * (1 - ease(t, -0.09, 0.38)) + (edge + 65) * ease(t, 0.56, 1.08)
  const dip = ease(t, 0.34, 0.425) - ease(t, 0.43, 0.53)
  const honk = ease(t, 0.51, 0.56) - ease(t, 0.6, 0.69)
  const bob = 4 * Math.sin(((x + 65) * tau) / 84) ** 2
  const headX = 44 + dip * 21
  const headY = -136 + dip * 105 - bob - 11 * honk
  const bill = '#ff993d'
  oval(x, -2, 68, 7, '#23364630')
  at(x, 0, 0, () => {
    for (let i = 0; i < 2; i++) {
      const foot = step(x + 65, 84, i)
      at(foot.x, foot.y, -0.025 * foot.y, () => {
        line(`M0 -7 L${-foot.x - 5} ${-42 - foot.y - bob}`, ink, 8)
        line(`M0 -7 L${-foot.x - 5} ${-42 - foot.y - bob}`, bill, 3)
        path('M-4 -8 Q0 -15 16 -10 L23 -4 Q26 0 17 0 H0 Q-6 0 -4 -8Z', i ? bill : '#dd732f', ink)
      })
    }
    const neck = `M31 ${-58 - bob} C62 -67 18 ${headY + 21} ${headX} ${headY}`
    line(neck, ink, 29)
    line(neck, paper, 23)
    at(0, -bob, 0, () => {
      path('M42 -63 C54 -18 -31 -12 -54 -51 L-73 -78 Q-52 -68 -31 -74 Q6 -88 25 -67', paper, ink)
      path('M-51 -50 Q-5 -31 40 -58 Q29 -21 -21 -34Z', '#d3e1e6')
      at(8, -59, 0.24 * honk + bob * 0.025, () => {
        path('M8 0 Q-4 -24 -61 -7 Q-33 19 -23 10 Q0 18 8 0Z', '#f4f2e8', ink)
        line('M-40 -2 l10 4 M-24 -3 l8 4', '#a6bdc8')
      })
    })
    at(headX, headY, 0, () => {
      path('M-12 13 C-29 -21 13 -31 19 -5 L16 8 Q6 19 -7 15', paper, ink)
      oval(6, -4, 3.4, 3.4, ink)
      line('M1 -12 l9 3', ink, 2)
      path('M16 -4 Q23 0 34 1 Q42 12 15 10Z', bill, ink)
      line('M19 6 L35 6', ink, 2)
    })
    if (honk)
      at(
        78,
        headY - 40,
        -0.16,
        () => {
          ctx.font = '1000 32px system-ui'
          ctx.lineWidth = 7
          ctx.strokeStyle = paper
          ctx.strokeText('HONK!', -36, 0)
          ctx.fillStyle = ink
          ctx.fillText('HONK!', -36, 0)
        },
        honk,
      )
  })
  // The paper stays on the ground until the tip of the bill reaches its corner.
  const held = t >= 0.425
  at(
    held ? x + headX + 32 : 32,
    held ? headY + 6 : -25,
    held ? ease(t, 0.43, 0.53) * (0.78 + 0.17 * Math.sin(46 * t) - 0.55 * ease(t, 0.59, 0.8)) : 0,
    () => {
      box(-4, -5, 108, 30, 3, paper, ink)
      ctx.fillStyle = '#bd3d32'
      ctx.font = 'bold 16px system-ui'
      ctx.fillText('DEADLINE', 5, 15)
    },
  )
}

function janitor({ oval, line, path, box, at, star }: Brushes, t: number, edge: number) {
  const travel = -edge * (1 - ease(t, -0.08, 0.27)) + (edge + 70) * ease(t, 0.71, 1.07)
  const x = travel - 58
  const cycle = 3 * Math.max(0, Math.min(1, (t - 0.27) / 0.42))
  const push = 0.5 - 0.5 * Math.cos(tau * cycle)
  const lift = 10 * Math.max(0, -Math.sin(tau * cycle))
  const bob = 5 * Math.sin((travel * tau) / 106) ** 2
  const skin = '#d99263'
  const pants = '#34617a'
  const brush = 87 + 52 * push
  const top = 71 + 21 * push
  const floor = -lift
  const handle = `M${top} -158 L${brush} ${floor - 25}`
  oval(x + 24, 0, 112, 8, '#23364626')
  at(x, 0, 0, () => {
    for (let i = 0; i < 2; i++) {
      const foot = step(travel, 106, i)
      const hip = i ? -13 : 13
      const leg = `M${hip} ${-67 - bob} Q${foot.x / 2 + hip + 10} -42 ${foot.x} ${foot.y - 10}`
      line(leg, ink, 23)
      line(leg, i ? pants : '#25465c', 16)
      at(foot.x, foot.y, 0, () => path('M-10 -14 H8 Q26 -11 23 0 H-10Z', '#473737', ink))
    }
    const lean = 10 + 12 * push
    const shoulder = -115 - bob + 6 * push
    at(0, -65 - bob, 0.19 + 0.23 * push, () => {
      box(-28, -67, 56, 68, 17, gold, ink)
      path('M-29 -33 H-7 V-65 H4 V-41 H28 V0 Q7 8 -28 0Z', pants, ink)
      oval(0, -35, 3, 3, gold)
      line('M6 -26 h13 v10 q-6 6 -13 0Z', '#91b7c9', 2)
      at(6, -88, -0.05 - 0.24 * ease(t, 0.69, 0.73), () => {
        oval(0, 0, 28, 30, skin, ink)
        path('M-28 -10 Q-29 17 -14 15 L-6 -13Z', '#573934', ink)
        oval(-15, 4, 6, 8, skin, ink, 2)
        oval(17, -2, 3, 4, ink)
        path('M25 0 Q38 7 26 10', skin, ink)
        line('M10 14 Q15 20 22 14', ink, 2)
        path('M-31 -10 Q-28 -42 0 -38 Q22 -37 26 -15Z', gold, ink)
        path('M-3 -14 Q35 -23 42 -11 Q29 -6 0 -9Z', '#d88c33', ink)
      })
    })
    line(handle, ink, 10)
    line(handle, '#be8453', 5)
    for (const rear of [true, false]) {
      const grip = rear ? 0.25 : 0.55
      const hx = top + grip * (brush - top)
      const hy = -158 + grip * (floor + 133)
      const sx = lean + (rear ? 12 : -23)
      const arm = `M${sx} ${shoulder} Q${sx + 4} ${hy + 22} ${hx} ${hy}`
      line(arm, ink, 18)
      line(arm, skin, 12)
      oval(sx, shoulder + 3, 12, 14, gold, ink)
      oval(hx, hy, 9, 9, skin, ink)
    }
    at(brush, floor, 0, () => {
      path('M-14 -24 H13 L25 0 H-24Z', gold, ink)
      line('M-8 -15 l-5 14 M0 -15 v14 M8 -15 l5 14', '#be783b', 2)
      box(-17, -30, 34, 10, 3, '#759ba2', ink)
    })
  })
  for (let i = 0; i < 18; i++) {
    const group = i % 3
    const u = ease(cycle, group + 0.12 + (i % 6) * 0.04, group + 0.72)
    if (u === 1) continue
    const dx = 55 + ((i * 13) % 34) + 55 * u
    const dy = -3 - (i % 7) - (14 + (i % 5) * 6) * Math.sin(Math.PI * u)
    oval(dx, dy, (1 - u) * 4, (1 - u) * 3, '#88634a')
  }
  for (let i = 0; i < 3; i++)
    star(8 + 42 * i, -24 - (i % 2) * 24, 15 * Math.sin(Math.PI * ease(t, 0.63 + 0.04 * i, 0.78 + 0.04 * i)), gold)
}
