// Isolated-world entry point.
//
// Installs exactly two methods on `globalThis.__lightrAgent`:
// - `snapshot`: Playwright aria tree (AI/ref mode) with whole-line truncation
// - `elementForRef`: triple-checked lookup used by element capture
//
// It deliberately exposes no `act`, `locate` or script-evaluation entry point.

import { createWorldToken, normalizeEpoch } from './generation'
import { RefTable } from './refs'
import { normalizeMaxChars, takeSnapshot } from './snapshot'

function install(): void {
  if (globalThis.__lightrAgent) return

  const token = createWorldToken()
  const refs = new RefTable()
  let lastGeneration = ''
  let lastHref = ''

  const agent: LightrAgent = {
    snapshot(options = {}) {
      const epoch = normalizeEpoch(options.epoch)
      const maxChars = normalizeMaxChars(options.maxChars)
      const result = takeSnapshot({ token, epoch, maxChars })
      refs.replaceAll(result.refs, result.generation)
      lastGeneration = result.generation
      lastHref = result.href
      return {
        tree: result.tree,
        generation: result.generation,
        truncated: result.truncated,
      }
    },

    elementForRef(generation, ref) {
      if (generation !== lastGeneration) return null
      if (location.href !== lastHref) return null
      return refs.resolve(generation, ref)
    },
  }

  Object.defineProperty(globalThis, '__lightrAgent', {
    value: Object.freeze(agent),
    configurable: true,
    writable: false,
    enumerable: false,
  })
}

install()
