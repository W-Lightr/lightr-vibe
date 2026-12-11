# Implement — Univer 表格编辑器与 xlsx 导出

## 执行顺序

1. **依赖**
   - `pnpm add --store-dir .pnpm-store @univerjs/presets @univerjs/preset-sheets-core xlsx`
   - 确认 locale 文件路径（en-US / zh-CN）。

2. **SheetEditor**
   - 新增 `src/views/office/components/SheetEditor.vue`。
   - `onMounted` 创建 Univer + 工作簿。
   - 顶部标题 + 「导出 Excel」按钮。
   - `onBeforeUnmount` dispose。
   - 导出：`getDataRange().getValues()` → SheetJS → `工作簿.xlsx`。

3. **工作区接入**
   - `OfficeWorkspaceView.vue`：
     ```vue
     <WordEditor v-if="mode === 'doc'" />
     <SheetEditor v-else-if="mode === 'sheet'" />
     <OfficeComingSoon v-else :mode="mode" />
     ```

4. **验证**
   - `pnpm build`。
   - 浏览器打开 `/office`，切到表格，输入数据/公式，导出 xlsx。
   - 解压 xlsx 检查 `xl/worksheets/sheet1.xml` 存在且包含数据。
   - 切换模式后返回表格仍可用。

## 关键文件

- `src/views/office/components/SheetEditor.vue`
- `src/views/office/OfficeWorkspaceView.vue`
- `package.json` / `pnpm-lock.yaml`

## 验证结果

- `pnpm build`：通过。
- 浏览器实测：切到表格模式后 Univer 渲染（容器 484 个子节点），可点击单元格输入 `200`。
- 导出 `univer-export-edit.xlsx`：包含 `xl/worksheets/sheet1.xml`，数据含「示例数据」与新增 `200`。
- 模式切换：文档 → 表格 → 文档 → 表格，Univer 可重新挂载。
- 表格模式右侧 AI 面板改为「下一阶段」占位，避免误改 Word 文档。
- 性能：SheetEditor 改为 `defineAsyncComponent` 懒加载，Univer 独立 chunk（约 6.9 MB）不进入 Office 主 chunk。

## 回滚点

- 移除 SheetEditor 与依赖，恢复 OfficeComingSoon 占位。
- 不影响文档模式与 Rust 工具链。
