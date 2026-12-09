// 知识库前端类型：与 Rust `knowledge::commands` / `store` 的 DTO 对齐。

export type KnowledgeProcessStatus = 'processed' | 'stale' | 'failed' | 'unprocessed'

export interface KnowledgeBase {
  id: string
  name: string
  isDefault: boolean
  /** 目录 mtime（毫秒）。 */
  updatedAt: number
}

export interface KnowledgeNode {
  /** 相对 raws/<kbId>/ 的 posix 路径。 */
  id: string
  name: string
  type: 'file' | 'directory'
  childCount?: number
  size?: number
  /** 文件绝对路径（仅文件）。 */
  sourcePath?: string
}

export interface KnowledgeFileStatus {
  status: KnowledgeProcessStatus
  wikiPath?: string
  /** 上次只生成了元信息占位页（解析失败），可点「重新解析」。 */
  needsReparse?: boolean
}

export interface KnowledgeSettings {
  enabled: boolean
  /** 0 = 仅手动。 */
  pollIntervalMinutes: number
  /** 默认引擎的模型 id。 */
  processingModelKey: string | null
  agentConcurrency: number
}

export interface KnowledgeRoundResult {
  skipped: boolean
  reason?: string
  added: number
  changed: number
  moved: number
  deleted: number
  batches: number
}

export interface WikiPageContent {
  path: string
  content: string
}

export const KNOWLEDGE_CHANGED_EVENT = 'knowledge://changed'
export const KNOWLEDGE_PROCESSING_EVENT = 'knowledge://processing'
