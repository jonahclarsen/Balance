<script lang="ts" module>
  // Iridescent rings a surface with a conic gradient (see app.css). On a tall
  // task list WebKit redraws that gradient for every tile, on every edit. Each
  // edge is a straight line through it, so a linear gradient shows the same
  // colors: the angle `offset` from an edge's middle is reached at tan(offset).
  const COLORS = [['pink', 0], ['aqua', 0.34], ['gold', 0.67], ['pink', 1]] as const
  const START = 120

  function colorAt(angle: number) {
    const turn = (((angle - START) % 360) + 360) % 360 / 360
    const next = COLORS.findIndex(([, stop]) => stop > turn)
    const [from, start] = COLORS[next - 1]!
    const [to, end] = COLORS[next]!
    const share = (end - turn) / (end - start) * 100
    return `color-mix(in srgb, var(--iridescent-border-${from}) ${share.toFixed(3)}%, var(--iridescent-border-${to}))`
  }

  // `half` is the distance from the ring's center to the edge.
  function edge(direction: string, middle: number, half: string, clockwise: 1 | -1) {
    const offsets = [80, 82.5, 85, 87, 88.5, 89.3].flatMap((offset) => [offset, -offset])
    for (let offset = -75; offset <= 75; offset += 7.5) offsets.push(offset)
    // The gradient's own color stops fall between the samples.
    for (const [, stop] of COLORS.slice(1)) {
      const offset = (START + stop * 360 - middle + 540) % 360 - 180
      if (Math.abs(offset) < 89) offsets.push(offset)
    }
    const stops = offsets.map((offset) => ({ color: colorAt(middle + offset), at: Math.tan(offset * Math.PI / 180) * clockwise }))
    stops.sort((a, b) => a.at - b.at)
    return `linear-gradient(${direction}, ${stops.map(({ color, at }) => `${color} calc(50% + ${half} * ${at.toFixed(5)})`).join(', ')})`
  }

  const edges = [
    edge('to right', 0, '50cqh', 1),
    edge('to bottom', 90, '50cqw', 1),
    edge('to right', 180, '50cqh', -1),
    edge('to bottom', 270, '50cqw', -1),
  ]
</script>

<!-- Keep it before the rows: WebKit gives whatever paints after the focused row
     its own layer. It stays hidden in other themes. -->
<div class="task-list-ring" aria-hidden="true">
  {#each edges as background}<i style:--edge={background}></i>{/each}
</div>
