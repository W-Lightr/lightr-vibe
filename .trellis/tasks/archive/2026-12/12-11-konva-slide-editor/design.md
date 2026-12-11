# Design — Vue-Konva 演示编辑器与 pptx 导出

## 架构

```text
OfficeWorkspaceView
  └─ mode === 'slide' → SlideEditor (lazy)

SlideEditor.vue
  ├─ 幻灯片列表（缩略图）
  ├─ Vue-Konva Stage 800×450
  │    ├─ Rect 背景
  │    └─ Text[]（draggable / click 选中）
  ├─ 属性面板：文本、字号、颜色、删除
  └─ 导出 PPT → PptxGenJS
```

## 数据模型

```ts
interface SlideTextElement {
  id: string
  x: number
  y: number
  width: number
  text: string
  fontSize: number
  fill: string
}

interface SlidePage {
  id: string
  title: string
  elements: SlideTextElement[]
}
```

- `slides` 数组，`activeSlideId` 当前页。
- 默认一页，包含一个标题文本元素。
- 新建页默认空元素，标题「幻灯片 N」。

## 画布

- Stage：`800 × 450`，16:9。
- 背景 Rect：白色 + 细边框。
- 文本元素：`v-text`，`draggable`，`@dragend` 更新 x/y。
- 选中：点击文本设置 `selectedId`，属性面板显示。

## 导出

```ts
const pptx = new pptxgen()
pptx.layout = 'LAYOUT_16x9'
for (const page of slides) {
  const slide = pptx.addSlide()
  slide.background = { color: 'FFFFFF' }
  for (const el of page.elements) {
    slide.addText(el.text, {
      x: (el.x / 800) * 10,
      y: (el.y / 450) * 5.625,
      w: (el.width / 800) * 10,
      h: 0.8,
      fontSize: el.fontSize,
      color: el.fill.replace('#', ''),
      fontFace: 'Arial',
    })
  }
}
await pptx.writeFile({ fileName: '演示文稿.pptx' })
```

- 800×450 对应 10×5.625 英寸。
- 颜色去掉 `#`，PptxGenJS 接受 6 位 hex。
- 文本框高度固定 0.8 英寸（MVP）。

## 文件职责

| 文件 | 职责 |
|---|---|
| `src/views/office/components/SlideEditor.vue` | 幻灯片状态、Konva 画布、属性、导出 |
| `src/views/office/OfficeWorkspaceView.vue` | 演示模式懒加载 SlideEditor |
| `package.json` / `pnpm-lock.yaml` | `vue-konva` / `konva` / `pptxgenjs` |

## 关键取舍

1. **Vue-Konva 而不是 HTML 绝对定位**：画布模型更接近 PPT，后续可扩展形状/图片/缩放。
2. **800×450 编辑坐标**：适配 Office 窗口主区域，导出时映射到 16:9 英寸。
3. **文本元素 MVP**：先打通「多页 + 拖拽 + 导出」，图片/形状下一阶段。
4. **PptxGenJS 而不是 GenOffice**：不依赖外部安装，先保证可导出真实 pptx。

## 风险与缓解

- Konva 组件类型：使用 `vue-konva/core` 局部组件，必要时最小化事件类型。
- 画布尺寸：固定 800×450，父容器 overflow-auto。
- 导出坐标：统一用 800×450 → 10×5.625 英寸换算。
- 包体积：SlideEditor 懒加载，独立 chunk。
