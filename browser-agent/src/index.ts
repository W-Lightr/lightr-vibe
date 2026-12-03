// Isolated-world entry point.
//
// Installs exactly four methods on `globalThis.__lightrAgent`:
// - `snapshot`: Playwright aria tree (AI/ref mode) with whole-line truncation
// - `elementForRef`: triple-checked lookup used by element capture
// - `act`: one of click / hover / type / press / select against a ref
// - `locate`: where a host-delivered pointer would have to land
//
// Everything that resolves a ref lives here, under the staleness rules that
// live with the snapshot; `act.ts` only ever receives an element.

import {
  clickAt,
  describe,
  hoverAt,
  isDisabledControl,
  pointAt,
  pointerReach,
  pressOn,
  selectIn,
  typeInto,
  type ActionError,
  type ActionRequest,
  type ActionFailure,
  type ScrollReport,
} from './act'
import { createWorldToken, normalizeEpoch } from './generation'
import { RefTable } from './refs'
import { normalizeMaxChars, takeSnapshot } from './snapshot'

function clamp(n: unknown, low: number, high: number, fallback: number): number {
  const value = typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : fallback
  return Math.min(high, Math.max(low, value))
}

function install(): void {
  if (globalThis.__lightrAgent) return

  const token = createWorldToken()
  const refs = new RefTable()
  let lastGeneration = ''
  let lastHref = ''
  let hasSnapshot = false
  let snapshotSeq = 0

  /** The last snapshot still describes the page: same generation, same address. */
  function isCurrent(generation: string): boolean {
    return hasSnapshot && generation === lastGeneration && location.href === lastHref
  }

  /**
   * Resolve the ref under the world's staleness rules. Returns the element
   * (or `null` for a ref-less press) or the failure to hand back.
   */
  function resolveTarget(
    generation: string,
    ref: string | null,
  ): Element | null | LightrAgentActFail {
    const url = location.href
    const fail = (detail: string): LightrAgentActFail => ({
      ok: false,
      url,
      code: 'stale',
      detail,
    })
    if (!hasSnapshot)
      return fail('该标签还没有可用的快照。先调用 browser_snapshot，再用新快照里的 ref 操作。')
    if (location.href !== lastHref)
      return fail('页面在快照之后发生了导航或地址变化，ref 已失效。重新快照后再操作。')
    if (generation !== lastGeneration)
      return fail('这个 ref 属于更早的快照，或页面已经导航。重新调用 browser_snapshot 并使用新快照里的 ref。')
    if (ref === null) return null
    const found = refs.lookup(generation, ref)
    if (found.ok) return found.element
    if (found.reason === 'element-gone')
      return fail('这个 ref 指向的元素已离开文档。重新快照后再操作。')
    if (found.reason === 'generation')
      return fail('这个 ref 属于更早的快照，或页面已经导航。重新调用 browser_snapshot 并使用新快照里的 ref。')
    return fail('这个 ref 不属于当前快照。重新调用 browser_snapshot 并使用新 ref。')
  }

  const agent: LightrAgent = {
    snapshot(options = {}) {
      const epoch = normalizeEpoch(options.epoch)
      const maxChars = normalizeMaxChars(options.maxChars)
      const result = takeSnapshot({ token, sequence: ++snapshotSeq, epoch, maxChars })
      refs.replaceAll(result.refs, result.generation)
      lastGeneration = result.generation
      lastHref = result.href
      hasSnapshot = true
      return {
        tree: result.tree,
        generation: result.generation,
        truncated: result.truncated,
      }
    },

    elementForRef(generation, ref) {
      if (!isCurrent(generation)) return null
      return refs.resolve(generation, ref)
    },

    act(generation, ref, request: ActionRequest): LightrAgentActResult {
      const url = location.href
      const failed = (
        code: ActionError,
        detail: string,
        note?: string,
      ): LightrAgentActFail => ({ ok: false, url, code, detail, ...(note ? { note } : {}) })
      const resolved = resolveTarget(generation, ref)
      if (resolved && !(resolved instanceof Element)) return resolved
      const element = resolved as Element | null

      switch (request.kind) {
        case 'click':
        case 'hover': {
          if (!element) return failed('unsupported', `${request.kind} 需要 ref。`)
          if (isDisabledControl(element))
            return failed('disabled', `${describe(element)} 是禁用状态。`)
          const point = pointAt(element)
          if ('error' in point) return failed(point.error, point.detail)
          const blocked = pointerReach(element, point)
          if (blocked) return failed(blocked.error, blocked.detail)
          if (request.kind === 'click') {
            const count = clamp(request.count, 1, 3, 1)
            const delivered = clickAt(
              element,
              point,
              request.button === 'right' ? 'right' : 'left',
              count,
              () => isCurrent(generation) && element.isConnected,
            )
            if (delivered < count)
              return failed(
                'stale',
                `第 ${delivered} 击后页面发生变化（共 ${count} 击）；请重新快照。`,
              )
          } else hoverAt(element, point)
          return { ok: true, url: location.href }
        }
        case 'type': {
          if (!element) return failed('unsupported', 'type 需要 ref。')
          const failure = typeInto(element, String(request.text ?? ''))
          if (failure) return failed(failure.error, failure.detail)
          if (request.submit) {
            const after = pressOn(null, 'Enter')
            if ('error' in after) return failed(after.error, after.detail)
          }
          return { ok: true, url: location.href }
        }
        case 'press': {
          const done = pressOn(element, String(request.key ?? ''))
          if ('error' in done) return failed(done.error, done.detail)
          return {
            ok: true,
            url: location.href,
            ...(done.scrolled ? { scrolled: done.scrolled as ScrollReport } : {}),
          }
        }
        case 'select': {
          if (!element) return failed('unsupported', 'select 需要 ref。')
          const values = Array.isArray(request.values)
            ? request.values.map(String)
            : [String(request.values ?? '')]
          const failure = selectIn(element, values)
          if (failure) return failed(failure.error, failure.detail)
          return { ok: true, url: location.href }
        }
        default: {
          const kind = String((request as { kind?: unknown }).kind)
          return failed('unsupported', `"${kind}" 不是支持的动作。`)
        }
      }
    },

    locate(generation, ref): LightrAgentLocateResult {
      const url = location.href
      const failed = (failure: ActionFailure): LightrAgentActFail => ({
        ok: false,
        url,
        code: failure.error,
        detail: failure.detail,
      })
      const resolved = resolveTarget(generation, ref)
      if (resolved && !(resolved instanceof Element)) return resolved
      const element = resolved as Element | null
      if (!element) return { ok: false, url, code: 'unsupported', detail: 'locate 需要 ref。' }
      if (isDisabledControl(element))
        return failed({ error: 'disabled', detail: `${describe(element)} 是禁用状态。` })
      const point = pointAt(element)
      if ('error' in point) return failed(point)
      const blocked = pointerReach(element, point)
      if (blocked) return failed(blocked)
      return { ok: true, url: location.href, x: point.x, y: point.y }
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
