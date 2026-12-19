// AppSelect 的选项类型（单独模块导出，`<script setup>` 不允许 ES 导出）。
export interface AppSelectOption {
  label: string
  value: string | number
  /** 禁选项（仍展示，说明为什么不可用） */
  disabled?: boolean
  /** 行尾补充说明，如「不可用」 */
  hint?: string
}
