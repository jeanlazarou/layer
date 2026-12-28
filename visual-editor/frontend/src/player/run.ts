// A .layer file made ready to run outside the editor: by an exported page
// (page.ts) or by another app (embed.ts).
import { buildProgram, conditionNames, describeLocation, locateIssue, projectFromSplit, type Program, type Project } from '../program'
import type { Issue, Layer, RunResult, SplitResult } from '../types'
import { callInterpreter, completeRun } from '../wasm/interpreter'

type Values = Record<string, unknown>

/** The compressed interpreter, unpacked. */
export async function gunzip(bytes: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  if (!('DecompressionStream' in window)) throw new Error('this page needs a more recent browser')
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

export function readProgram(source: string): Project {
  const split = callInterpreter<SplitResult>('parseLayerFile', source)
  if (!split.success) throw new Error(split.errors?.map(e => e.message).join('\n') || 'the program could not be read')
  return projectFromSplit(split)
}

/** One line per issue, with the layer it is in. */
const describe = (issues: Issue[], program: Program, layers: Layer[]) =>
  issues.map(issue => [describeLocation(locateIssue(issue, program), layers), issue.message].filter(Boolean).join('  ')).join('\n')

/**
 * The program with these layers, run as the editor does: the active layers, the
 * variables their conditions read, and t for pictures. `given` are the variables
 * of a layer added by withData.
 */
export function prepare(project: Project, layers: Layer[], vars: Values, given: Values = {}) {
  const program = buildProgram(layers, project.mainCode, project.blend)
  const names = conditionNames(layers)
  const set = { ...Object.fromEntries(Object.entries(vars).filter(([v]) => names.has(v))), ...given }
  const run = (options: { model?: unknown; messages?: unknown[]; t?: number } = {}): RunResult => {
    const { t = 0, ...app } = options
    return completeRun(callInterpreter('executeLayer', program.source, JSON.stringify({ ...app, vars: program.usesScene ? { ...set, t } : set })))
  }
  return { program, run, describe: (issues: Issue[]) => describe(issues, program, layers) }
}

export type Prepared = ReturnType<typeof prepare>

/**
 * Data from outside, the Layer way: a layer on top of the others replaces the
 * functions without parameters that have the data's names, `fn lines() = …`
 * for {lines: …}. What the program has no function for is left out. The values
 * are passed as variables: they never become source code.
 */
export function withData(project: Project, data: Values): { project: Project; given: Values } {
  const takes = (name: string) => /^[A-Za-z_]\w*$/.test(name) && project.layers.some(l => new RegExp(`\\bfn\\s+${name}\\s*\\(\\s*\\)`).test(l.code))
  const names = Object.keys(data).filter(name => data[name] !== undefined && takes(name))
  if (names.length === 0) return { project, given: {} }

  let layerName = 'given'
  while (project.layers.some(l => l.name === layerName)) layerName += '_'
  const layer: Layer = {
    id: layerName,
    name: layerName,
    enabled: true,
    color: '#607d8b',
    locked: true,
    code: names.map(name => `fn ${name}() = given_${name}`).join('\n'),
  }
  // Replaced, not combined, whatever the program's blend mode is.
  const perFunction = { ...project.blend.perFunction, ...Object.fromEntries(names.map(name => [name, 'override' as const])) }
  return {
    project: { ...project, layers: [layer, ...project.layers], blend: { ...project.blend, perFunction } },
    given: Object.fromEntries(names.map(name => [`given_${name}`, data[name]])),
  }
}
