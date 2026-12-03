import { formatGeneration } from './generation'
import { generateAriaTree, renderAriaTree } from '../vendor/playwright/injected/ariaSnapshot'

/** Default snapshot budget; the host may lower or raise it. */
export const DEFAULT_MAX_CHARS = 40000

export interface SnapshotInput {
  token: string
  sequence: number
  epoch: number
  maxChars: number
}

export interface SnapshotOutput {
  tree: string
  generation: string
  truncated: boolean
  href: string
  refs: Map<string, Element>
}

/** Normalize the caller's `maxChars`: `0` means "no truncation". */
export function normalizeMaxChars(value: unknown): number {
  if (value === undefined) return DEFAULT_MAX_CHARS
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CHARS
  if (value === 0) return 0
  if (value < 0) return DEFAULT_MAX_CHARS
  return Math.floor(value)
}

/**
 * Truncate by whole lines so the YAML stays parseable.
 * A first line that already exceeds the budget yields an empty tree so the
 * caller knows to raise `maxChars`.
 */
export function truncateByLine(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (maxChars === 0) return { text, truncated: false }
  if (text.length <= maxChars) return { text, truncated: false }
  const lines = text.split('\n')
  const kept: string[] = []
  let total = 0
  for (const line of lines) {
    const next = kept.length === 0 ? line.length : total + 1 + line.length
    if (next > maxChars) return { text: kept.join('\n'), truncated: true }
    kept.push(line)
    total = next
  }
  return { text, truncated: false }
}

/**
 * Render the Playwright aria tree in its AI/ref mode.
 *
 * `epoch` is passed to `generateAriaTree` because the vendored renderer embeds
 * it in the emitted ref (`s<epoch>e<id>`). The generation returned to the host
 * still carries the world token, so refs from another document cannot match.
 */
export function takeSnapshot(input: SnapshotInput): SnapshotOutput {
  const href = location.href
  const root = document.body ?? document.documentElement
  const generation = formatGeneration(input.token, input.sequence, input.epoch)
  const aria = generateAriaTree(root, input.epoch)
  const full = renderAriaTree(aria, { ref: true })
  const cut = truncateByLine(full, input.maxChars)
  const refs = new Map<string, Element>()
  for (const [element, id] of aria.ids) {
    const ref = `s${input.epoch}e${id}`
    // Only keep refs the caller can actually see in the returned YAML.
    if (cut.text.includes(`[ref=${ref}]`)) refs.set(ref, element)
  }
  return { tree: cut.text, generation, truncated: cut.truncated, href, refs }
}
