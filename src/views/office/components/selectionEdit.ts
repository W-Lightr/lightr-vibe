// 选中文本的 AI 修改请求：气泡输入框 → 左侧 Agent 面板。
export interface SelectionEditRequest {
  /** 用户输入的修改要求 */
  instruction: string
  /** 选中的纯文本，作为 Agent 定位与修改的上下文 */
  text: string
  /** 选区起止所在的顶层块索引（用于 office_apply_ops 定位） */
  blockFrom: number
  blockTo: number
}
