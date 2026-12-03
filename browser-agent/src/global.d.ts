import type { ActionError, ActionRequest, ScrollReport } from './act'

export {}

declare global {
  interface LightrAgentSnapshotOptions {
    /** Character budget; `0` disables truncation; `undefined` means 40000. */
    maxChars?: number
    /** Host-owned document epoch, incremented on every main-frame commit. */
    epoch?: number
  }

  interface LightrAgentSnapshot {
    tree: string
    generation: string
    truncated: boolean
  }

  interface LightrAgentActOk {
    ok: true
    url: string
    scrolled?: ScrollReport
  }

  interface LightrAgentActFail {
    ok: false
    url: string
    code: ActionError
    detail: string
    note?: string
  }

  type LightrAgentActResult = LightrAgentActOk | LightrAgentActFail

  interface LightrAgentLocateOk {
    ok: true
    url: string
    x: number
    y: number
  }

  type LightrAgentLocateResult = LightrAgentLocateOk | LightrAgentActFail

  interface LightrAgent {
    snapshot(options?: LightrAgentSnapshotOptions): LightrAgentSnapshot
    elementForRef(generation: string, ref: string): Element | null
    act(generation: string, ref: string | null, request: ActionRequest): LightrAgentActResult
    locate(generation: string, ref: string): LightrAgentLocateResult
  }

  var __lightrAgent: LightrAgent | undefined
}
