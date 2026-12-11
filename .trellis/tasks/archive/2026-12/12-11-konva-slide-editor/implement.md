# Implement — Vue-Konva 演示编辑器与 pptx 导出

## 执行顺序

1. **依赖**
   - `pnpm add --store-dir .pnpm-store vue-konva konva pptxgenjs`

2. **SlideEditor**
   - 新增 `src/views/office/components/SlideEditor.vue`。
   - 数据：`slides` / `activeSlideId` / `selectedId`。
   - 缩略图列表：新建/切换/删除。
   - Konva Stage 800×450：背景 Rect + Text[]。
   - 文本拖拽、选中、属性编辑、删除。
   - 导出：PptxGenJS `writeFile`。

3. **工作区接入**
   - `OfficeWorkspaceView.vue`：
     ```ts
     const SlideEditor = defineAsyncComponent(() => import('./components/SlideEditor.vue'))
     ```
     ```vue
     <OfficeComingSoon v-else-if="mode === 'slide'" ... />
     <SlideEditor v-else />
     ```
     或直接 `v-else-if="mode === 'slide'"` 渲染 SlideEditor，占位组件可移除。

4. **验证**
   - `pnpm build`。
   - 浏览器 `/office` → 演示：画布渲染、添加文本、拖拽、改字号/颜色、切页、导出。
   - 解压 pptx 检查 `ppt/slides/slide1.xml`、`slide2.xml` 与文本。

## 关键文件

- `src/views/office/components/SlideEditor.vue`
- `src/views/office/OfficeWorkspaceView.vue`
- `package.json` / `pnpm-lock.yaml`

## 验证结果

- `pnpm build`：通过。
- 浏览器实测：演示模式渲染 Konva 画布；添加文本、修改字号、新建第 2 页均正常。
- 导出 `slide-export.pptx`：包含 `ppt/slides/slide1.xml` 与 `slide2.xml`，`slide1.xml` 含 `Hello Slide`。
- 无控制台错误。
- SlideEditor 懒加载，独立 chunk（约 500 KB），不进入 Office 主 chunk。

## 回滚点

- 移除 SlideEditor 与依赖，恢复 OfficeComingSoon 占位。
- 不影响文档/表格模式。
