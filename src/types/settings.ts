// 设置页域类型：分区 id、菜单条目与 `browser.json` 形状。
// why 放 types/：<script setup> 不允许 export（Vue SFC 限制），
// 且 type-safety.md 要求域类型集中在 src/types/。

// 只引用类型：`browser.ts` 反向 re-export 本文件的 BrowserSettings，
// `import type` 不产生运行期循环。
import type { GrantLevel } from './browser'

/**
 * `browser.json` 的 wire 形状：与 `src-tauri/src/browser/types.rs::BrowserSettings`
 * 逐字段对应（camelCase）。`version` 固定为 1，读取宽进由 Rust 负责。
 */
export interface BrowserSettings {
  version: number
  enabled: boolean
  /** 浏览器 Agent 工具组；false 时既无 MCP 广告也无读取能力。 */
  toolsEnabled: boolean
  /** 用户新开标签首次提交可授权 origin 时套用的默认级别。 */
  defaultAgentGrant: GrantLevel
  /** 脚本执行：页面主世界执行代码，默认关闭。 */
  evalEnabled: boolean
  /** 每次执行脚本前是否弹确认卡；默认关闭（design §6.6）。 */
  evalApprovalOn: boolean
  /** 快照未显式传 maxChars 时的默认预算。 */
  snapshotMaxChars: number
}

/** 与 Rust `BrowserSettings::default()` 一致；读取失败时的兜底。 */
export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  version: 1,
  enabled: false,
  toolsEnabled: false,
  defaultAgentGrant: 'none',
  evalEnabled: false,
  evalApprovalOn: false,
  snapshotMaxChars: 40000,
}

/** 设置分区 id：本期仅 'agent' 真实可用，其余为禁用占位（design D4 预留） */
export type SettingsSectionId =
  | 'agent'
  | 'appearance'
  | 'general'
  | 'collaboration'
  | 'mcp'
  | 'skills'
  | 'skill-packs'
  | 'model-providers'
  | 'quick-messages'
  | 'browser'
  | 'knowledge'
  | 'computer'
  | 'shortcuts'
  | 'version-control'
  | 'message-channels'
  | 'web-service'
  | 'logs'
  | 'system'
