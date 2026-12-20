// 上下文压缩事件的统一解析（唯一 owner）。
//
// 各家 ACP adapter 上报压缩的方式不一样：
// - opencode：`session_info_update` 的 `_meta["opencode/compaction"]`
// - claude：合成工具调用上的 `_meta.contextCompaction`
// - 部分适配器：`sessionUpdate: "compaction_update"` / `"compaction"`，或 `update.compaction`
// 形状未知一律返回 null（宽容：不报错、不误渲染）。

export interface CompactionEvent {
  /** 可展示的补充说明（token 数、摘要等），可能为空 */
  detail?: string
}

const META_KEYS = [
  'contextCompaction',
  'opencode/compaction',
  'compaction',
  'goose/compaction',
  'codex/compaction',
  'claude/compaction',
]

function detailFrom(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  for (const key of ['reason', 'message', 'summary', 'description', 'note']) {
    const text = record[key]
    if (typeof text === 'string' && text.trim()) return text.trim().slice(0, 200)
  }
  const before = record.tokensBefore
  const after = record.tokensAfter
  if (typeof before === 'number' && typeof after === 'number' && before > 0) {
    const beforeK = Math.round(before / 1000)
    const afterK = Math.round(after / 1000)
    return `${beforeK}k → ${afterK}k tokens`
  }
  if (typeof before === 'number' && before > 0) {
    return `压缩前约 ${Math.round(before / 1000)}k tokens`
  }
  return undefined
}

/**
 * 从一条 session/update（以及附带的 `_meta`）里解析压缩事件。
 * `update` 允许传任意记录；不是压缩事件时返回 null。
 */
export function parseCompaction(update: unknown, meta?: unknown): CompactionEvent | null {
  const record = (update && typeof update === 'object' ? update : {}) as Record<string, unknown>
  const kind = typeof record.sessionUpdate === 'string' ? record.sessionUpdate : ''
  if (kind === 'compaction' || kind === 'compaction_update' || kind === 'compaction_summary') {
    return { detail: detailFrom(record) ?? detailFrom(record.content) }
  }
  if (record.compaction) return { detail: detailFrom(record.compaction) }

  const metas = [record._meta, meta]
  for (const candidate of metas) {
    if (!candidate || typeof candidate !== 'object') continue
    const obj = candidate as Record<string, unknown>
    for (const key of META_KEYS) {
      const value = obj[key]
      if (value === undefined || value === null || value === false) continue
      return { detail: detailFrom(value) }
    }
  }
  return null
}
