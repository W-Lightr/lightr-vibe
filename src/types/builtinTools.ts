// 内置技能（随应用发布的内置 MCP 工具组）域类型。
// 与 `src-tauri/src/builtin_tools.rs::BuiltinToolView` 逐字段对应（camelCase）。

export interface BuiltinTool {
  id: string
  name: string
  description: string
  /** 该组包含的工具名（展示用）。 */
  tools: string[]
  /** 开关状态；关闭后新会话不再注入该工具组。 */
  enabled: boolean
  /** 开关之外仍生效的前置条件，例如还需开启浏览器工具组。 */
  requirement: string | null
}

/** 「关于 → 调试」展示的运行时信息。 */
export interface AppDebugInfo {
  version: string
  identifier: string
  platform: string
  arch: string
  dataDir: string
}
