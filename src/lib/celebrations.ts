export type CompletionCelebrationCategory = 'pretty' | 'funny' | 'culture' | 'ui' | 'trippy' | 'maximum'

export type CompletionCelebrationEngine =
  | 'atmosphere'
  | 'particles'
  | 'character'
  | 'collage'
  | 'geometry'
  | 'ui'
  | 'psychedelic'

export type CompletionCelebrationDefinition = {
  id: string
  name: string
  description: string
  icon: string
  category: CompletionCelebrationCategory
  engine: CompletionCelebrationEngine
  recipe: string
  durationMs: number
  intensity: 1 | 2 | 3 | 4 | 5
  palette: readonly [string, string, string]
}

export const COMPLETION_CELEBRATIONS = [
  {
    id: 'stained-glass-sunrise',
    name: 'Stained-Glass Sunrise',
    description: 'The day cracks into jewel-colored panes, then sunrise shines through.',
    icon: '🌅', category: 'pretty', engine: 'geometry', recipe: 'stained-glass', durationMs: 3400, intensity: 3,
    palette: ['#ef476f', '#ffd166', '#118ab2'],
  },
  {
    id: 'bell-of-now',
    name: 'Bell of Now',
    description: 'One clear bell sends gentle ripples through this finished moment: here, now.',
    icon: '🔔', category: 'pretty', engine: 'atmosphere', recipe: 'bell-of-now', durationMs: 4200, intensity: 1,
    palette: ['#d7b66d', '#6f8f83', '#f4ead4'],
  },
  {
    id: 'loving-kindness-ripple',
    name: 'Loving-Kindness Ripple',
    description: 'A warm wish travels outward: may I be well, may you be well, may all be well.',
    icon: '💗', category: 'pretty', engine: 'atmosphere', recipe: 'metta-ripple', durationMs: 4800, intensity: 1,
    palette: ['#e8899d', '#f1bd87', '#fff0dc'],
  },
  {
    id: 'enough-for-today',
    name: 'Enough for Today',
    description: 'A small flame settles beside a quiet reminder: this day was lived, and it is enough.',
    icon: '🕯️', category: 'pretty', engine: 'atmosphere', recipe: 'enough', durationMs: 4400, intensity: 1,
    palette: ['#f0a45d', '#8d6f68', '#f7e6c8'],
  },
  {
    id: 'lights-out',
    name: 'Lights Out',
    description: 'Every window in town clicks off one by one, until the last one winks goodnight.',
    icon: '🌃', category: 'pretty', engine: 'atmosphere', recipe: 'lights-out', durationMs: 4800, intensity: 2,
    palette: ['#ffd27a', '#26335c', '#f6e7c1'],
  },
  {
    id: 'paper-boat',
    name: 'Paper Boat',
    description: 'The finished list folds itself into a paper boat and drifts off downstream.',
    icon: '⛵', category: 'pretty', engine: 'collage', recipe: 'paper-boat', durationMs: 4800, intensity: 2,
    palette: ['#fbf8f0', '#6fb3d9', '#2f5d7c'],
  },
  {
    id: 'deadline-goose',
    name: 'Deadline Goose',
    description: 'A goose steals the final deadline and honks offscreen. No follow-up questions.',
    icon: '🪿', category: 'funny', engine: 'character', recipe: 'goose', durationMs: 3800, intensity: 3,
    palette: ['#f7f4e8', '#f1a93b', '#5f88b8'],
  },
  {
    id: 'tiny-janitor',
    name: 'Tiny Janitor',
    description: 'Management sent one extremely small employee to sweep away the remaining stress.',
    icon: '🧹', category: 'funny', engine: 'character', recipe: 'janitor', durationMs: 5000, intensity: 2,
    palette: ['#f6c453', '#64a6bd', '#7a5c45'],
  },
  {
    id: 'department-of-done',
    name: 'Department of Done',
    description: 'Your paperwork was reviewed and found suspiciously complete.',
    icon: '🗃️', category: 'funny', engine: 'collage', recipe: 'approved', durationMs: 2800, intensity: 3,
    palette: ['#c43131', '#f4e7ce', '#243443'],
  },
  {
    id: 'mic-drop',
    name: 'Mic Drop',
    description: 'You did the whole day. Balance drops the mic on your behalf.',
    icon: '🎤', category: 'funny', engine: 'character', recipe: 'mic-drop', durationMs: 3800, intensity: 3,
    palette: ['#2a2a30', '#ffd36b', '#ff5d8f'],
  },
  {
    id: 'papel-picado-breeze',
    name: 'Papel Picado Breeze',
    description: 'A bright cut-paper banner arrives because finished days deserve decorations.',
    icon: '🎏', category: 'culture', engine: 'collage', recipe: 'papel-picado', durationMs: 4200, intensity: 2,
    palette: ['#ef476f', '#06d6a0', '#ffd166'],
  },
  {
    id: 'kintsugi',
    name: 'Kintsugi',
    description: 'A cracked tea bowl is mended with gold. The day was never flawless; it is whole.',
    icon: '🍵', category: 'culture', engine: 'geometry', recipe: 'kintsugi', durationMs: 4800, intensity: 2,
    palette: ['#e2b04a', '#2e4a4f', '#efe4d2'],
  },
  {
    id: 'interface-inhale',
    name: 'Interface Inhale',
    description: 'Everything breathes in, breathes out, and finds there is nothing left to do.',
    icon: '🫧', category: 'ui', engine: 'ui', recipe: 'inhale', durationMs: 3500, intensity: 2,
    palette: ['#9ce5d8', '#c5b3ff', '#f9cae5'],
  },
  {
    id: 'zero-gravity',
    name: 'Zero Gravity',
    description: 'Gravity takes the rest of the day off. Your tasks float loose, then settle back home.',
    icon: '🪐', category: 'ui', engine: 'ui', recipe: 'zero-gravity', durationMs: 4800, intensity: 3,
    palette: ['#b8c0ff', '#ffd6a5', '#9be7c4'],
  },
  {
    id: 'lotus',
    name: 'One Drop',
    description: 'A single drop wakes a lotus on a still pond.',
    icon: '🪷', category: 'pretty', engine: 'atmosphere', recipe: 'lotus', durationMs: 5000, intensity: 1,
    palette: ['#183f4a', '#80dbca', '#f792a3'],
  },
  {
    id: 'sand',
    name: 'Let It Go',
    description: 'A sand mandala takes shape. One little breeze carries it away.',
    icon: '🌀', category: 'culture', engine: 'geometry', recipe: 'sand', durationMs: 5000, intensity: 2,
    palette: ['#452850', '#fbb952', '#8eeddd'],
  },
  {
    id: 'koi',
    name: 'Moon Thief',
    description: 'A koi takes a bite out of the moon reflected in its pond.',
    icon: '🎏', category: 'pretty', engine: 'character', recipe: 'koi', durationMs: 5000, intensity: 2,
    palette: ['#17294b', '#69c5cb', '#f77c52'],
  },
  {
    id: 'cairn',
    name: 'A Fine Balance',
    description: 'A tower of stones finds its balance under one last feather.',
    icon: '🪶', category: 'pretty', engine: 'geometry', recipe: 'cairn', durationMs: 4800, intensity: 1,
    palette: ['#27485b', '#9acac0', '#ffbf76'],
  },
  {
    id: 'incense',
    name: 'Distant Hills',
    description: 'A wisp of incense draws a mountain range at dusk.',
    icon: '🏔️', category: 'pretty', engine: 'atmosphere', recipe: 'incense', durationMs: 5000, intensity: 1,
    palette: ['#343858', '#94c3c9', '#f6ae81'],
  },
  {
    id: 'saucer',
    name: 'Pasture Pickup',
    description: 'A flying saucer gives the last cow a lift home.',
    icon: '🛸', category: 'funny', engine: 'character', recipe: 'saucer', durationMs: 4800, intensity: 3,
    palette: ['#202451', '#79ebc8', '#fdaa85'],
  },
  {
    id: 'snail',
    name: 'Personal Best',
    description: 'One snail breaks the tape at a blistering one inch per hour.',
    icon: '🐌', category: 'funny', engine: 'character', recipe: 'snail', durationMs: 5000, intensity: 2,
    palette: ['#18434a', '#92d9b4', '#ff9457'],
  },
  {
    id: 'toaster',
    name: 'Breakfast Tomorrow',
    description: 'The sun pops out of a toaster, perfectly golden.',
    icon: '🍞', category: 'funny', engine: 'character', recipe: 'toaster', durationMs: 4200, intensity: 3,
    palette: ['#592e4d', '#ff9181', '#ffce52'],
  },
  {
    id: 'crab',
    name: 'Cut Here',
    description: 'A crab snips the cord holding the day in place.',
    icon: '🦀', category: 'funny', engine: 'character', recipe: 'crab', durationMs: 4500, intensity: 2,
    palette: ['#143c55', '#7eddd8', '#ff7057'],
  },
  {
    id: 'volcano',
    name: 'Dormant',
    description: 'An ominous rumble turns out to be a very big snore.',
    icon: '🌋', category: 'funny', engine: 'character', recipe: 'volcano', durationMs: 5000, intensity: 2,
    palette: ['#342451', '#a998ee', '#f99460'],
  },
  {
    id: 'rail',
    name: 'Night Express',
    description: 'A little train takes a shortcut through two holes in the sky.',
    icon: '🚂', category: 'trippy', engine: 'geometry', recipe: 'rail', durationMs: 5000, intensity: 3,
    palette: ['#21214e', '#83ddf3', '#fc8f79'],
  },
  {
    id: 'whale',
    name: 'Whale Weather',
    description: 'A passing whale brings a brief shower of stars.',
    icon: '🐋', category: 'pretty', engine: 'character', recipe: 'whale', durationMs: 5000, intensity: 2,
    palette: ['#1b3056', '#83cbdd', '#ffce83'],
  },
  {
    id: 'iris',
    name: 'Inner Space',
    description: 'A blink reveals an entire solar system behind one eyelid.',
    icon: '👁️', category: 'trippy', engine: 'psychedelic', recipe: 'iris', durationMs: 4800, intensity: 3,
    palette: ['#281948', '#5df1df', '#ff8395'],
  },
  {
    id: 'hourglass',
    name: 'Borrowed Time',
    description: 'The last grain of sand sprouts a tiny tree inside an hourglass.',
    icon: '🌱', category: 'pretty', engine: 'geometry', recipe: 'hourglass', durationMs: 5000, intensity: 1,
    palette: ['#153f40', '#99d595', '#fbc77d'],
  },
  {
    id: 'zipper',
    name: 'Zip It Up',
    description: 'A giant zipper closes the last sliver of daylight.',
    icon: '🤐', category: 'trippy', engine: 'ui', recipe: 'zipper', durationMs: 4600, intensity: 3,
    palette: ['#191d48', '#80cde3', '#ffac66'],
  },
  {
    id: 'tuck',
    name: 'Tucked In',
    description: 'The moon pulls up a patchwork quilt and nods off.',
    icon: '🌙', category: 'pretty', engine: 'character', recipe: 'tuck', durationMs: 5000, intensity: 1,
    palette: ['#262a5e', '#8fb8e8', '#ffb37a'],
  },
  {
    id: 'octopus',
    name: 'All Hands',
    description: 'An octopus ticks eight boxes in one go, then celebrates with every arm it has.',
    icon: '🐙', category: 'funny', engine: 'character', recipe: 'octopus', durationMs: 4800, intensity: 3,
    palette: ['#164a63', '#ff7f6b', '#ffd166'],
  },
  {
    id: 'dolls',
    name: 'Full House',
    description: 'Four nesting dolls hop inside each other until everyone is home.',
    icon: '🪆', category: 'culture', engine: 'character', recipe: 'dolls', durationMs: 5000, intensity: 2,
    palette: ['#4a2450', '#4fb3a5', '#ffc861'],
  },
  {
    id: 'globe',
    name: 'Let It Settle',
    description: 'A shaken snow globe goes quiet, and somebody inside puts the light on.',
    icon: '🔮', category: 'pretty', engine: 'geometry', recipe: 'globe', durationMs: 5000, intensity: 2,
    palette: ['#2f3f66', '#bfe6f2', '#e8a45c'],
  },
  {
    id: 'domino',
    name: 'Chain Reaction',
    description: 'One tiny domino works its way up to the button that switches off the sun.',
    icon: '🌞', category: 'funny', engine: 'geometry', recipe: 'domino', durationMs: 4800, intensity: 3,
    palette: ['#1e2450', '#8ed8ee', '#ff6259'],
  },
  {
    id: 'yarn',
    name: 'Loose Ends',
    description: 'A kitten bats a ball of yarn and accidentally ties everything up in a bow.',
    icon: '🧶', category: 'funny', engine: 'character', recipe: 'yarn', durationMs: 5000, intensity: 2,
    palette: ['#4b3a6b', '#ff7fa8', '#f5a65b'],
  },
  {
    id: 'peel',
    name: 'Peel Here',
    description: 'A small bat peels off the daytime sky. Night was underneath all along.',
    icon: '🦇', category: 'trippy', engine: 'geometry', recipe: 'peel', durationMs: 4800, intensity: 3,
    palette: ['#1c2350', '#8fd6f0', '#ffc857'],
  },
  {
    id: 'app-demands-applause',
    name: 'The App Demands Applause',
    description: 'Balance informs the operating system that this achievement concerns everyone.',
    icon: '👏', category: 'maximum', engine: 'ui', recipe: 'applause', durationMs: 3400, intensity: 5,
    palette: ['#f4b942', '#ef6f6c', '#2f6f68'],
  },
  {
    id: 'infinite-feedback-cathedral',
    name: 'Infinite Feedback Cathedral',
    description: 'The day falls through a neon tunnel made from echoes of its own interface.',
    icon: '🌀', category: 'maximum', engine: 'psychedelic', recipe: 'feedback-tunnel', durationMs: 5000, intensity: 5,
    palette: ['#ff2bd6', '#28e7ff', '#7dff58'],
  },
  {
    id: 'layout-poltergeist',
    name: 'Layout Poltergeist',
    description: 'The panes leave their assigned seats, orbit the room, and return pretending nothing happened.',
    icon: '👁️', category: 'maximum', engine: 'ui', recipe: 'poltergeist', durationMs: 5200, intensity: 5,
    palette: ['#70ffba', '#7f36ff', '#ff477e'],
  },
  {
    id: 'non-euclidean-office',
    name: 'Non-Euclidean Office',
    description: 'The sidebar becomes a ceiling and the task list takes a shortcut through impossible geometry.',
    icon: '📐', category: 'maximum', engine: 'ui', recipe: 'non-euclidean', durationMs: 5400, intensity: 5,
    palette: ['#18f2ff', '#ff3fd1', '#f4ff52'],
  },
  {
    id: 'recursive-ui-fever',
    name: 'Recursive UI Fever',
    description: 'Balance dreams about Balance dreaming about Balance until the checks wake it up.',
    icon: '🪞', category: 'maximum', engine: 'psychedelic', recipe: 'recursive-fever', durationMs: 5600, intensity: 5,
    palette: ['#ff2a9d', '#00f0ff', '#b6ff35'],
  },
  {
    id: 'reality-buffer-overflow',
    name: 'Reality Buffer Overflow',
    description: 'The interface desynchronizes into moving slabs, briefly exceeds reality, and hard-snaps home.',
    icon: '📺', category: 'maximum', engine: 'ui', recipe: 'buffer-overflow', durationMs: 5000, intensity: 5,
    palette: ['#ff335f', '#24ffd1', '#7950ff'],
  },
] as const satisfies readonly CompletionCelebrationDefinition[]

export type ConcreteCompletionCelebrationId = (typeof COMPLETION_CELEBRATIONS)[number]['id']
export type CompletionCelebrationId = 'random' | ConcreteCompletionCelebrationId

export const DEFAULT_COMPLETION_CELEBRATION_ID: CompletionCelebrationId = 'random'

export const COMPLETION_CELEBRATION_OPTIONS = [
  {
    id: 'random',
    name: 'Random',
    description: 'Pick a different celebration whenever a day is completed.',
    icon: '🎲', category: 'pretty', engine: 'particles', recipe: 'random', durationMs: 0, intensity: 1,
    palette: ['#71e5c6', '#7d8cff', '#e187ff'],
  },
  ...COMPLETION_CELEBRATIONS,
] as const satisfies readonly CompletionCelebrationDefinition[]

const COMPLETION_CELEBRATIONS_BY_ID = new Map<ConcreteCompletionCelebrationId, (typeof COMPLETION_CELEBRATIONS)[number]>(
  COMPLETION_CELEBRATIONS.map((celebration) => [celebration.id, celebration]),
)

export function normalizeCompletionCelebrationId(value: unknown): CompletionCelebrationId {
  return value === 'random' || (typeof value === 'string' && COMPLETION_CELEBRATIONS_BY_ID.has(value as ConcreteCompletionCelebrationId))
    ? value as CompletionCelebrationId
    : DEFAULT_COMPLETION_CELEBRATION_ID
}

export function getCompletionCelebration(id: CompletionCelebrationId) {
  if (id === 'random') {
    return COMPLETION_CELEBRATIONS[Math.floor(Math.random() * COMPLETION_CELEBRATIONS.length)]
  }
  return COMPLETION_CELEBRATIONS_BY_ID.get(id) ?? COMPLETION_CELEBRATIONS[0]
}
