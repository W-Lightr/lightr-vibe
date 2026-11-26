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

  interface LightrAgent {
    snapshot(options?: LightrAgentSnapshotOptions): LightrAgentSnapshot
    elementForRef(generation: string, ref: string): Element | null
  }

  var __lightrAgent: LightrAgent | undefined
}
