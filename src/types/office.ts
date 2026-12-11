// Office 文档创作领域类型：模式、草稿与展示元数据集中定义，避免组件内重复字面量。
// why: 后续 Word / 表格 / 演示会各自扩展，但模式枚举先保持最小稳定集合。

import type { JSONContent } from '@tiptap/core'

export type OfficeMode = 'doc' | 'sheet' | 'slide'

/** Word 文档草稿：Tiptap JSON 是唯一内容模型，HTML 仅作为编辑器内部渲染结果 */
export interface OfficeDocDraft {
  version: 1
  title: string
  content: JSONContent
  updatedAt: number
}

export interface OfficeModeOption {
  value: OfficeMode
  label: string
  description: string
}

export const OFFICE_MODES: OfficeModeOption[] = [
  { value: 'doc', label: '文档', description: '写作与排版' },
  { value: 'sheet', label: '表格', description: '数据与公式' },
  { value: 'slide', label: '演示', description: '幻灯片与讲稿' },
]
