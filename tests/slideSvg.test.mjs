import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TEMPLATE_PLACEHOLDER_DATA_URI,
  convertSvgToSlide,
  convertSvgToSlideSync,
  parseConstrainedSvg,
  revertSlideFallback,
} from '../src/views/office/components/slideSvg.ts'

const BLUE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_1PX = BLUE_PNG

test('rejects scripts, events, foreignObject, links, entities, external images and malformed geometry', () => {
  const attacks = [
    '<svg viewBox="0 0 960 540"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10" onclick="alert(1)"/></svg>',
    '<svg viewBox="0 0 960 540" onload="alert(1)"><rect width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10" ONMOUSEENTER="x()"/></svg>',
    '<svg viewBox="0 0 960 540"><foreignObject width="100" height="100"><body>html</body></foreignObject></svg>',
    '<svg viewBox="0 0 960 540"><iframe src="https://evil.test"/></svg>',
    '<svg viewBox="0 0 960 540"><object data="x"/></svg>',
    '<svg viewBox="0 0 960 540"><a href="https://evil.test"><text x="1" y="10">点我</text></a></svg>',
    '<svg viewBox="0 0 960 540"><use href="#g1"/><g id="g1"><rect width="10" height="10"/></g></svg>',
    '<svg viewBox="0 0 960 540"><use href="https://evil.test/s.svg#x"/></svg>',
    '<svg viewBox="0 0 960 540"><style>rect{fill:red}</style><rect width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540" class="evil"><rect width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><mask id="m"><rect width="10" height="10"/></mask></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10" mask="url(#m)"/></svg>',
    '<svg viewBox="0 0 960 540"><animate attributeName="opacity" from="1" to="0"/></svg>',
    '<svg viewBox="0 0 960 540"><set attributeName="opacity" to="0"/></svg>',
    '<svg viewBox="0 0 960 540"><image href="https://evil.test/a.png" width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><image href="javascript:alert(1)" width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><image href="' + PNG_1PX + '" width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><image href="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+" width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10" fill="url(https://evil.test/g)"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10" filter="url(http://evil.test/f)"/></svg>',
    '<svg viewBox="0 0 960 540" style="background:url(http://evil.test)"><rect width="10" height="10"/></svg>',
    '<!DOCTYPE svg [<!ENTITY x "secret">]><svg viewBox="0 0 960 540"><text x="1" y="10">&x;</text></svg>',
    '<svg viewBox="0 0 960 540"><text x="1" y="10">&nbsp;</text></svg>',
    '<svg viewBox="0 0 960 540"><text x="1" y="10">&mdash;</text></svg>',
    '<svg viewBox="0 0 960 540"><text x="1" y="10">a & b</text></svg>',
    '<svg viewBox="0 0 960 540"><rect width="NaN" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="Infinity" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="1000000" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="-5" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><text x="10" y="20" font-size="20px">px 单位禁用</text></svg>',
    '<svg viewBox="0 0 960 540"><text x="10" y="20"><tspan text-anchor="middle">x</tspan></text></svg>',
    '<svg viewBox="0 0 960 540" transform="scale(2)"><rect width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><rect width="10" height="10"/></svg><svg/>',
    '<svg viewBox="0 0 0 540"><rect width="10" height="10"/></svg>',
    '<svg viewbox="0 0 960 540"><rect width="10" height="10"/></svg>',
    '<svg viewBox="0 0 960 540"><path d="M0 0 X10 10 Z"/></svg>',
  ]
  for (const svg of attacks) {
    assert.throws(() => parseConstrainedSvg(svg), /SVG 校验失败/, 'must reject: ' + svg.slice(0, 80))
  }

  // 超限体积、超深嵌套与超节点数
  assert.throws(() => parseConstrainedSvg('<svg viewBox="0 0 960 540">' + '<g>'.repeat(40) + '</g>'.repeat(40) + '</svg>'), /SVG 校验失败/)
  const manyRects = '<svg viewBox="0 0 960 540">' + '<rect width="1" height="1"/>'.repeat(900) + '</svg>'
  assert.throws(() => parseConstrainedSvg(manyRects), /SVG 校验失败/)
  assert.throws(() => parseConstrainedSvg('x'.repeat(270_000)), /SVG 校验失败/)
})

test('converts constrained shapes, tspans and anchors to native editable SlidePage objects at 0.75 scale', async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#0F172A" data-pptx-layer="master"/>
    <g id="title-slot" data-pptx-bounds="80 80 800 100">
      <text x="80" y="140" font-size="40" font-family="Arial, Microsoft YaHei, sans-serif" font-weight="700" fill="#FFFFFF">标题第一行</text>
    </g>
    <g opacity="0.5"><circle cx="640" cy="360" r="100" fill="#38BDF8"/></g>
    <rect x="100" y="300" width="200" height="60" rx="12" fill="#FFFFFF" opacity="0.8"/>
    <line x1="100" y1="600" x2="400" y2="600" stroke="#CBD5E1" stroke-width="4"/>
    <text x="640" y="520" text-anchor="middle" font-size="24" fill="#E2E8F0">居中说明</text>
    <text x="1200" y="680" text-anchor="end" font-size="16" fill="#CBD5E1">右对齐页脚</text>
  </svg>`
  const { page } = await convertSvgToSlide({ svg, pageId: 'p1', idPrefix: 'p1', title: '标题第一行' })
  assert.equal(page.id, 'p1')
  assert.equal(page.background, '#0F172A')
  assert.equal(page.title, '标题第一行')
  // 标题被置首
  assert.equal(page.elements[0].text, '标题第一行')
  // 1280→960 缩放 0.75：fontSize 40*0.75=30
  assert.equal(page.elements[0].fontSize, 30)
  assert.ok(page.shapes.some(s => s.kind === 'ellipse' && Math.abs(s.opacity - 0.5) < 0.01))
  const round = page.shapes.find(s => s.kind === 'roundRect')
  assert.ok(round && Math.abs(round.x - 75) < 0.01 && Math.abs(round.width - 150) < 0.01)
  // 居中文本框中心对齐锚点 x=480
  const center = page.elements.find(e => e.text === '居中说明')
  assert.equal(center.align, 'center')
  assert.ok(Math.abs((center.x + center.width / 2) - 480) < 2)
  const right = page.elements.find(e => e.text.startsWith('右对齐'))
  assert.equal(right.align, 'right')
})

test('merges tspan continuation lines into one editable paragraph frame', async () => {
  const svg = `<svg viewBox="0 0 960 540"><text x="50" y="100" font-size="20" fill="#111111"><tspan x="50" dy="0">第一行内容</tspan><tspan x="50" dy="30">第二行内容</tspan><tspan x="50" dy="30">第三行内容</tspan></text></svg>`
  const { page } = await convertSvgToSlide({ svg, pageId: 'p-tspan' })
  assert.equal(page.elements.length, 1)
  assert.equal(page.elements[0].text, '第一行内容\n第二行内容\n第三行内容')
})

test('binds only internal asset keys and native chart/table data without prototype fallback artifacts', async () => {
  const svg = `<svg viewBox="0 0 1280 720">
    <rect x="0" y="0" width="1280" height="720" fill="#FFFFFF" data-pptx-layer="master"/>
    <g data-pptx-placeholder="picture" data-pptx-bounds="0 0 640 720">
      <image x="0" y="0" width="640" height="720" href="${TEMPLATE_PLACEHOLDER_DATA_URI}"/>
    </g>
    <g data-pptx-placeholder="chart" data-native-chart="main" data-pptx-bounds="40 40 500 300">
      <g><rect x="40" y="40" width="500" height="300" fill="#fff"/><text x="50" y="60" font-size="14">Actual</text></g>
    </g>
    <g data-native-table="main" data-pptx-bounds="700 40 500 300">
      <g><text x="710" y="60" font-size="14">Adoption</text></g>
    </g>
  </svg>`
  const { page, missingAssets } = await convertSvgToSlide({
    svg,
    pageId: 'p-bind',
    assets: { main: { src: PNG_1PX, credit: '作者 / CC BY' } },
    charts: { main: { kind: 'bar', categories: ['一月', '二月'], series: [{ name: '真实系列', values: [11, 22] }], legend: false } },
    tables: { main: { cells: [['指标', '数值'], ['增速', '11%']], header: true } },
  })
  assert.equal(missingAssets, 0)
  assert.equal(page.images.length, 1)
  assert.equal(page.images[0].credit, '作者 / CC BY')
  assert.equal(page.images[0].width, 480)
  assert.equal(page.charts.length, 1)
  assert.deepEqual(page.charts[0].categories, ['一月', '二月'])
  assert.deepEqual(page.charts[0].series[0].values, [11, 22])
  assert.equal(page.tables.length, 1)
  assert.equal(page.tables[0].rows, 2)
  assert.equal(page.tables[0].cols, 2)
  assert.deepEqual(page.tables[0].cells[1], ['增速', '11%'])
  const serialized = JSON.stringify(page)
  assert.ok(!serialized.includes(TEMPLATE_PLACEHOLDER_DATA_URI), '1x1 placeholder must not leak')
  assert.ok(!serialized.includes('Actual') && !serialized.includes('Adoption'), 'prototype fallback labels must be dropped')
  assert.ok(page.layerOrder.length === 3)

  // 缺内部素材绑定时省略图片并报告 missingAssets，不画黑框/占位图
  const missing = await convertSvgToSlide({ svg, pageId: 'p-missing' })
  assert.equal(missing.page.images?.length ?? 0, 0)
  assert.ok(missing.missingAssets >= 1)
})

test('complex paths degrade locally to native approximation or bounded raster, and revert cleanly', async () => {
  const curve = '<svg viewBox="0 0 960 540"><rect x="0" y="0" width="960" height="540" fill="#FFFFFF" data-pptx-layer="master"/><path d="M20 20 C120 0 200 100 260 40 Q320 0 380 80 L380 180 L20 180 Z" fill="#185ABD"/><text x="40" y="260" font-size="24" fill="#111111">正文保持原生可编辑</text></svg>'

  // 同步/无栅格器：保留原生近似形状 + native-approx 降级记录
  const syncResult = convertSvgToSlideSync({ svg: curve, pageId: 'p-curve', design: { layoutRef: 'x', layoutFamily: 'y', styleId: 'z', provenance: { source: 'ppt-master', styleId: 's', repository: '', version: '1', commit: 'c', shortCommit: 'c', license: 'MIT', licensePath: 'LICENSE' }, svgSource: 'composed-svg', fallbacks: [] } })
  const approxFallback = syncResult.page.design.fallbacks[0]
  assert.ok(approxFallback && approxFallback.kind === 'native-approx')
  assert.ok(approxFallback.sourceSvg.includes('<path'))
  assert.equal(syncResult.page.elements[0].text, '正文保持原生可编辑')

  // 注入成功局部栅格器：只替换对应近似层为同 ID 栅格图，保留 layerOrder 与文本原生性
  const rasterResult = await convertSvgToSlide({
    svg: curve,
    pageId: 'p-curve-r',
    rasterizeComplex: async (fragment, box) => {
      assert.ok(fragment.includes('<svg') && fragment.includes('<path'))
      assert.ok(box.width > 0 && box.height > 0)
      return PNG_1PX
    },
    design: syncResult.page.design,
  })
  assert.equal(rasterResult.page.images.length, 1)
  assert.equal(rasterResult.page.images[0].id, rasterResult.page.design.fallbacks[0].replaceAssetIds[0])
  assert.equal(rasterResult.page.images[0].id, 'p-curve-r-shape-0')
  assert.ok(rasterResult.page.layerOrder.includes('p-curve-r-shape-0'))
  assert.equal(rasterResult.page.design.fallbacks[0].kind, 'raster')
  assert.equal(rasterResult.page.elements.length, 1)
  assert.ok(rasterResult.page.layerOrder.includes(rasterResult.page.images[0].id))

  // 栅格器超时/失败时回退原生近似层，不抛错
  const failedRaster = await convertSvgToSlide({
    svg: curve,
    pageId: 'p-curve-f',
    rasterizeComplex: async () => { throw new Error('渲染失败') },
    design: syncResult.page.design,
  })
  assert.equal(failedRaster.page.images?.length ?? 0, 0)
  assert.equal(failedRaster.page.design.fallbacks[0].kind, 'native-approx')

  // 回退：移除降级替代对象与记录，其他原生文本与图形保留
  const reverted = revertSlideFallback(rasterResult.page, rasterResult.page.design.fallbacks[0].id)
  assert.equal(reverted.design.fallbacks.length, 0)
  assert.equal(reverted.images?.length ?? 0, 0)
  assert.ok(!reverted.layerOrder.includes(rasterResult.page.images[0].id))
  assert.equal(reverted.elements[0].text, '正文保持原生可编辑')
  assert.equal(revertSlideFallback(reverted, 'unknown-id'), reverted)
})
