# Word 查找替换与页面设置

## Goal

按 GenOffice 补 Word 页三项高频能力：查找/替换、水平标尺、页面设置，且设置要影响纸张与导出。

## 参考

- `apps/docs/src/renderer/components/FindPanel.tsx` + `editor/find.ts`：查找/替换 UI 与引擎。
- `apps/docs/src/renderer/components/Ruler.tsx`：英寸刻度（major 1440 / mid 720 / minor 180 twips）。
- `PaperSizeDialog.tsx` / `MarginDialog.tsx`：纸张预设、方向、页边距与最小正文区校验。

## 已完成

- 查找/替换面板（Ctrl+F / 功能区按钮）：查找/替换标签、上一个/下一个、大小写、全字、
  正则、突出显示、替换 / 全部替换；纯函数查找引擎 + Tiptap 3 manual Decoration 高亮。
- 水平标尺：英寸刻度、左右边距拖柄（正文区 ≥1440 twips）、缩进滑块提示、可开关。
- 页面设置：A4/A5/Letter/Legal 预设、纵向/横向、四边页边距（cm）；写入草稿
  `pageSetup`，驱动纸张/标尺/导出 docx。

## Acceptance Criteria

- [x] AC1：查找 3 处命中、3 个高亮、上一个/下一个计数正确。
- [x] AC2：单次替换与全部替换文本正确，正则模式可用，Esc 关闭。
- [x] AC3：标尺显示与开关生效；拖动边距改页面设置。
- [x] AC4：A5 横向后纸张视觉为 21×14.8cm；导出 docx `w:pgSz` 为 `w=8391 h=11906 orient=landscape`。
- [x] AC5：`vue-tsc --noEmit` 与 `pnpm build` 通过。
- [ ] AC6：桌面独立窗口实机核对（浏览器 1280×860 已验证）。

## 关键实现点

- 单个替换必须走 Tiptap command（`tr.insertText`），否则绕过 onUpdate 草稿不落盘。
- landscape 导出必须传交换后的 width/height + PageOrientation.LANDSCAPE。
- 页面设置弹窗的 `preview` 状态是所有修改的基准；A5 + 横向连续操作时不能基于 props.setup。

## 仍未对齐

批注、修订、多级列表、边框底纹、排序、图片、页眉页脚、导入 docx。
