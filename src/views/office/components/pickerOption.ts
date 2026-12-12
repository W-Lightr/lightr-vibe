// Ribbon 下拉选择器的选项模型：字体 / 字号 / 行距 / 纸张共用。
export interface PickerOption {
  value: string
  label: string
  /** 右侧补充说明（如字号磅数、纸张尺寸） */
  hint?: string
  /** 字体族预览（字体选择器专用） */
  family?: string
}
