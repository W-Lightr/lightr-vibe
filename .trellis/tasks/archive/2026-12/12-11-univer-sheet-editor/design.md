# Design — Univer 表格编辑器与 xlsx 导出

## 架构

```text
OfficeWorkspaceView
  ├─ mode === 'doc'   → WordEditor
  ├─ mode === 'sheet' → SheetEditor
  └─ mode === 'slide' → OfficeComingSoon

SheetEditor.vue
  ├─ onMounted → createUniver({ presets: [UniverSheetsCorePreset({ container })] })
  ├─ univerAPI.createWorkbook({ name: 'Workbook' })
  ├─ 工具栏「导出 Excel」
  │    → univerAPI.getActiveWorkbook().getActiveSheet().getDataRange().getValues()
  │    → XLSX.utils.aoa_to_sheet
  │    → XLSX.writeFile
  └─ onBeforeUnmount → univer.dispose()
```

## 文件职责

| 文件 | 职责 |
|---|---|
| `src/views/office/components/SheetEditor.vue` | Univer 挂载、导出、生命周期 |
| `src/views/office/OfficeWorkspaceView.vue` | 表格模式渲染 SheetEditor |
| `package.json` / `pnpm-lock.yaml` | 新增 `@univerjs/presets`、`@univerjs/preset-sheets-core`、`xlsx` |

## Univer 接入

```ts
const created = createUniver({
  locale: LocaleType.EN_US,
  locales: { [LocaleType.EN_US]: mergeLocales(UniverPresetSheetsCoreEnUS) },
  presets: [UniverSheetsCorePreset({ container: container.value })],
})
univer = created.univer
univerAPI = created.univerAPI
univerAPI.createWorkbook({ name: 'Workbook' })
```

- 容器必须是已挂载、有尺寸的 DOM；放在 `flex-1 min-h-0` 区域。
- 卸载时调用 `univer.dispose()`。
- 若容器尺寸变化，Univer 自身处理 resize；必要时后续加 ResizeObserver。

## 导出契约

```ts
const workbook = univerAPI.getActiveWorkbook()
const sheet = workbook?.getActiveSheet()
const values = sheet?.getDataRange().getValues() ?? []
const ws = XLSX.utils.aoa_to_sheet(values)
const wb = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(wb, ws, sheet.getSheetName())
XLSX.writeFile(wb, '工作簿.xlsx')
```

- 空表：导出 A1 空单元格，仍生成合法 xlsx。
- 富文本/公式：`getValues()` 取计算值；公式文本导出不在 MVP 保证。
- 多工作表：MVP 只导出活动表。

## 关键取舍

1. **Univer 而不是自研网格**：开源、功能完整、Vue 可挂载。
2. **SheetJS 导出而不是 Univer exchange**：避免商业包；MVP 只导出活动表数据。
3. **英文 locale**：先确保可用；后续可换 zh-CN locale 文件。
4. **不做 xlsx 导入**：先打通编辑 + 导出闭环。

## 风险与缓解

- Univer 包体积较大：路由/组件懒加载，Office 窗口本身已独立 chunk。
- 容器尺寸为 0 时 Univer 不渲染：使用 `flex-1 min-h-0` + 固定高度父级。
- `getValues()` 对公式返回计算值：MVP 接受；后续可读 raw/formula。
- 版本漂移：所有 `@univerjs/*` 保持同一版本。
