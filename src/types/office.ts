// Office 文档创作领域类型：模式与展示元数据集中定义，避免组件内重复字面量。
// why: 后续 Word / 表格 / 演示会各自扩展，但模式枚举先保持最小稳定集合。

export type OfficeMode = 'doc' | 'sheet' | 'slide'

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
