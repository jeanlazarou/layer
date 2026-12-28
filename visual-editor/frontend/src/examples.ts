// The repository's examples/*.layer programs, bundled into the editor so
// they can be opened from the Examples dialog.
const files = import.meta.glob('../../../examples/*.layer', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

export interface Example {
  id: string
  title: string
  description: string
  source: string
  /** Pictures only: the moment shown in the dialog (the file's "# Define: t="). */
  time: number
}

export interface ExampleCategory {
  title: string
  description: string
  /** Shown with a drawing of each example. */
  pictures?: boolean
  examples: Example[]
}

/** The program shown on a first visit. */
export const START_EXAMPLE = 'scene_lyrics'

// Examples are listed in this order. One that is in no category goes in the last.
const CATEGORIES: (Omit<ExampleCategory, 'examples'> & { ids: string[] })[] = [
  {
    title: 'Pictures',
    description: 'They move, and every layer can be switched while they play.',
    pictures: true,
    ids: ['scene_lyrics', 'scene_song', 'scene_fireworks', 'scene_city', 'scene_spiral', 'scene_space'],
  },
  {
    title: 'Apps',
    description: 'Buttons and inputs send messages that change a model.',
    ids: ['app_counter', 'app_todo', 'app_rectangle', 'calculator', 'simple_calculator'],
  },
  {
    title: 'Combining layers',
    description: 'Ways for a layer to change what the ones below it do.',
    ids: ['debug_trace', 'fibonacci', 'conditional_shipping', 'blend_per_function', 'blend_fallback_cache', 'blend_collect_logging'],
  },
  {
    title: 'Language basics',
    description: 'One feature at a time.',
    ids: ['hello', 'factorial', 'boolean_patterns', 'list_operations', 'data_demo', 'ui_example', 'ui_demo', 'ui_dashboard'],
  },
]

/** The comments at the top of the file: a title, then a description. */
function headerOf(source: string): string[] {
  return source
    .split('\n')
    .filter(l => l.startsWith('#'))
    .map(l => l.replace(/^#\s?/, '').trim())
    .filter(Boolean)
}

const EXAMPLES: Example[] = Object.entries(files).map(([path, source]) => {
  const id = path.split('/').pop()!.replace(/\.layer$/, '')
  const [title, description] = headerOf(source)
  return { id, title: title ?? id, description: description ?? '', source, time: Number(source.match(/^# Define: t=(\S+)/m)?.[1] ?? 0) }
})

export const findExample = (id: string) => EXAMPLES.find(e => e.id === id)

const listed = new Set(CATEGORIES.flatMap(c => c.ids))

export const EXAMPLE_CATEGORIES: ExampleCategory[] = CATEGORIES.map(({ ids, ...category }, i) => ({
  ...category,
  examples: [
    ...ids.map(findExample).filter(e => e !== undefined),
    ...(i === CATEGORIES.length - 1 ? EXAMPLES.filter(e => !listed.has(e.id)) : []),
  ],
}))
