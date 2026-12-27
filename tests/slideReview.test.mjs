import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compositionSignature, repairReviewTargetPages, reviewDeckVisuals, runVisualReview } from '../src/views/office/components/slideReview.ts'
import { compileTemplatePage } from '../src/views/office/components/pptMaster.ts'
import { findSlideTheme } from '../src/views/office/components/slideTheme.ts'
import { qcSlidePages } from '../src/views/office/components/slideQc.ts'

const theme = findSlideTheme('minimal')

async function buildDeck() {
  const specs = [
    { kind: 'cover', title: '封面观点', subtitle: '汇报副标题' },
    { kind: 'content', title: '第二种版式：要点概览', points: ['要点 A1', '要点 A2'], layoutRef: 'presentation_core:two_content' },
    { kind: 'content', title: '重复页 A', points: ['重复要点 A1', '重复要点 A2'], layoutRef: 'presentation_core:three_card' },
    { kind: 'content', title: '重复页 B', points: ['重复要点 B1', '重复要点 B2'], layoutRef: 'presentation_core:three_card' },
    { kind: 'content', title: '重复页 C', points: ['重复要点 C1', '重复要点 C2'], layoutRef: 'presentation_core:three_card' },
    { kind: 'chart', title: '数据图表页', chart: { type: 'bar', categories: ['Q1', 'Q2'], series: [{ name: '数值', values: [10, 20] }] } },
    { kind: 'closing', title: '行动号召页', subtitle: '下一步计划' },
  ]
  const pages = []
  for (let i = 0; i < specs.length; i++) {
    const item = specs[i]
    const spec = { topic: '测试', theme, pages: [item] }
    const r = await compileTemplatePage({ spec, item, pageId: `deck-p${i + 1}`, idPrefix: `deck-p${i + 1}`, ...(item.layoutRef ? { layoutRef: item.layoutRef } : {}) })
    pages.push(r.page)
  }
  return pages
}

test('detects injected repetition, text occlusion and low contrast with specific 1-based page numbers', async () => {
  const pages = await buildDeck()
  // 第 3、4、5 页本身已是同一 three_card 族（连续 3 页构成重复）；再在第 6 页图表页注入文字遮挡，第 7 页注入低对比文字
  const chartIdx = 5
  pages[chartIdx].elements.push({
    id: 'inject-occ',
    x: pages[chartIdx].charts[0].x + 30,
    y: pages[chartIdx].charts[0].y + 30,
    width: 300,
    text: '压在图表上的大段说明文字',
    fontSize: 24,
    fill: '#FFFFFF',
  })
  pages[6].elements[0].fill = pages[6].background

  const report = reviewDeckVisuals(pages)
  assert.deepEqual(report.pageNumbers, [...report.pageNumbers].sort((a, b) => a - b))
  assert.ok([3, 4, 5].every(n => report.pageNumbers.includes(n)), 'repetition pages reported: ' + report.pageNumbers)
  assert.ok(report.issues.some(i => i.pageNumber === 6 && i.kind === 'occlusion' && i.message.includes('第 6 页')))
  assert.ok(report.issues.some(i => i.pageNumber === 7 && i.kind === 'contrast' && i.message.includes('第 7 页')))
  // 干净的封面与目录不被误伤为非重复问题
  assert.ok(!report.issues.some(i => i.pageNumber === 1 && i.kind === 'repetition'))

  // reviewDeckVisuals 本身绝不修改原页
  assert.equal(pages[6].elements[0].fill, pages[6].background)

  // 修复只影响报告的目标页：第 1 页、第 2 页（非目标）严格对象引用与 JSON 不变
  const nonTargetBefore = new Map()
  pages.forEach((p, i) => {
    if (!report.pageNumbers.includes(i + 1)) nonTargetBefore.set(i, JSON.stringify(p))
  })
  const repaired = await repairReviewTargetPages(pages, report, { theme })
  pages.forEach((p, i) => {
    if (nonTargetBefore.has(i)) {
      assert.equal(repaired[i], p, `non-target page ${i + 1} reference identity must be preserved`)
      assert.equal(JSON.stringify(repaired[i]), nonTargetBefore.get(i))
    }
    // 修复保留稳定页 ID
    assert.equal(repaired[i].id, p.id)
  })

  const after = reviewDeckVisuals(repaired)
  assert.ok(!after.issues.some(i => i.kind === 'repetition'), 'repetition resolved after repair: ' + JSON.stringify(after.issues))
  assert.ok(!after.issues.some(i => i.pageNumber === 6 && i.kind === 'occlusion'), 'chart occlusion resolved on page 6')
  assert.ok(!after.issues.some(i => i.pageNumber === 7 && i.kind === 'contrast'), 'contrast resolved on page 7')
})

test('non-vision review never claims screenshot or visual-model review and never sends images', async () => {
  const pages = await buildDeck()
  pages[0].elements[0].fill = pages[0].background // 注入第 1 页对比度问题作为目标

  let calls = 0
  const result = await runVisualReview(pages, {
    visionReview: false,
    theme,
    captureScreenshots: false,
    complete: async () => { calls++; return { text: '{"issues":[]}', model: 'm', provider: 'p' } },
    loadSettings: async () => ({ provider: 'openai', model: 'gpt-4o', apiKey: '', baseUrl: '', models: [{ id: 'gpt-4o', supportsVision: true }] }),
  })
  assert.equal(calls, 0)
  assert.equal(result.report.visualModelUsed, false)
  assert.equal(result.report.screenshotCaptured, false)
  assert.ok(result.report.visualModelNote.includes('未进行视觉模型截图审查'))
  assert.ok(!result.report.visualModelNote.includes('已完成截图审查'))
  // 第 2 页不是目标页时保持不变
  if (!result.report.unresolvedPages.includes(2) && !reviewDeckVisuals([pages[1]]).issues.length) {
    assert.equal(JSON.stringify(result.pages[1]), JSON.stringify(pages[1]))
  }

  // 即使用户显式点了视觉复核，但模型未勾选支持图片 → 不发送任何图片，明确说明原因
  let visionCalls = 0
  const blockedByModel = await runVisualReview(pages, {
    visionReview: true,
    theme,
    captureScreenshots: false,
    complete: async () => { visionCalls++; return { text: '{"issues":[]}', model: 'm', provider: 'p' } },
    loadSettings: async () => ({ provider: 'openai', model: 'text-only', apiKey: '', baseUrl: '', models: [{ id: 'text-only', supportsVision: false }] }),
  })
  assert.equal(visionCalls, 0)
  assert.equal(blockedByModel.report.visualModelUsed, false)
  assert.ok(blockedByModel.report.visualModelNote.includes('未在设置中勾选「支持图片」'))

  // 模型 supportsVision 为 null（未显式确认）同样不外发截图
  const nullVision = await runVisualReview(pages, {
    visionReview: true,
    theme,
    captureScreenshots: false,
    complete: async () => { visionCalls++; return { text: '{"issues":[]}', model: 'm', provider: 'p' } },
    loadSettings: async () => ({ provider: 'openai', model: 'unknown-vl', apiKey: '', baseUrl: '', models: [{ id: 'unknown-vl', supportsVision: null }] }),
  })
  assert.equal(visionCalls, 0)
  assert.equal(nullVision.report.visualModelUsed, false)

  // supportsVision=true 但当前环境没有 DOM 无法生成截图 → 绝不伪造截图发送给视觉模型
  let noDomCalls = 0
  const noDom = await runVisualReview(pages, {
    visionReview: true,
    theme,
    captureScreenshots: true,
    complete: async () => { noDomCalls++; return { text: '{"issues":[]}', model: 'm', provider: 'p' } },
    loadSettings: async () => ({ provider: 'openai', model: 'vl', apiKey: '', baseUrl: '', models: [{ id: 'vl', supportsVision: true }] }),
  })
  assert.equal(noDomCalls, 0)
  assert.equal(noDom.report.visualModelUsed, false)
  assert.ok(noDom.report.visualModelNote.includes('未进行视觉模型截图审查'))
})

test('conflict-safe review commit skips pages modified concurrently', async () => {
  const pages = await buildDeck()
  pages[0].elements[0].fill = pages[0].background
  const beforeAll = JSON.stringify(pages)

  // commitRepaired 模拟画布中目标页已被用户并发修改而拒绝写入 → 返回空接受列表，原稿保持不变
  const result = await runVisualReview(pages, {
    visionReview: false,
    theme,
    captureScreenshots: false,
    commitRepaired: async () => [],
  })
  assert.deepEqual(result.report.repairedPages, [])
  assert.equal(JSON.stringify(result.pages.map(p => JSON.parse(JSON.stringify(p)))), beforeAll)
  void compositionSignature
  void qcSlidePages
})
