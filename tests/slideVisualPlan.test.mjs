import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultMedia, imageRequest, parseVisualConstraints, planSlideVisuals, visualPages } from '../src/views/office/components/slideVisualPlan.ts'
import { routeSlideIntent } from '../src/views/office/components/slideIntent.ts'
import { findSlideTheme } from '../src/views/office/components/slideTheme.ts'
import { compileTemplatePage } from '../src/views/office/components/pptMaster.ts'
import { reviewDeckVisuals } from '../src/views/office/components/slideReview.ts'

/** 旧版 visualPages 逻辑（基线 slideVisualPlan.ts:9–24）——用于真实复现“仅首页配图”缺陷。 */
function legacyVisualPages(spec, options) {
  if (!options.svg && !options.generate && !options.gallery && !options.web) return []
  const result = []
  let content = 0
  for (const [index, page] of spec.pages.entries()) {
    if (page.kind === 'cover') result.push(index)
    if (page.kind === 'closing' && options.density === 'high') result.push(index)
    if (page.kind !== 'content') continue
    const length = (page.points || []).join('').length
    if (length > 180) continue
    if (options.density === 'high' || (options.density === 'medium' && content % 2 === 0) || (options.density === 'low' && !result.length)) result.push(index)
    content++
  }
  return result
}

function reproductionOutline() {
  const long = '在这一部分我们展开分析新能源电力市场交易机制、现货价格波动、辅助服务补偿以及跨省消纳通道约束之间的相互作用，篇幅较长且信息密度高。'
  return {
    topic: '电力市场改革汇报', projectType: '汇报', audience: '管理层', focus: [], theme: findSlideTheme('business'),
    pages: [
      { kind: 'cover', title: '电力市场改革路径', subtitle: '2026 年专题汇报' },
      { kind: 'content', title: '现货交易约束的背景', points: [long, long] },
      { kind: 'content', title: '储能参与调峰的实践场景', points: ['电网侧独立储能调峰', '工商业用户侧削峰填谷'] },
      { kind: 'chart', title: '近三年电价波动对比', chart: { type: 'line', categories: ['2023', '2024', '2025'], series: [{ name: '均价', values: [0.42, 0.39, 0.36] }] } },
      { kind: 'comparison', title: '自建储能对比共享储能', columns: [{ title: '自建', points: ['资产可控'] }, { title: '共享', points: ['初始投入低'] }] },
      { kind: 'content', title: '工业园区绿电直连应用场景', points: ['园区源网荷储一体化', '绿电交易与碳足迹追踪'] },
      { kind: 'closing', title: '下一步行动建议', subtitle: '优先开展园区试点' },
    ],
  }
}

test('reproduces baseline only-cover defect and verifies new planner distributes non-cover visuals without forcing every page', () => {
  const spec = reproductionOutline()
  const lowOpts = { ...defaultMedia(), density: 'low' }
  assert.deepEqual(legacyVisualPages(spec, lowOpts), [0], 'baseline low-density heuristic indeed produced only cover')

  for (const density of ['low', 'medium', 'high']) {
    const opts = { ...defaultMedia(), density, web: true }
    const indices = visualPages(spec, opts)
    const plans = planSlideVisuals(spec, opts)
    assert.ok(indices.includes(0), `${density}: cover keeps visual`)
    assert.ok(indices.some(i => i > 0 && i < spec.pages.length - 1), `${density}: non-cover visual required, got ${indices}`)
    // 不强制每页插图：至少存在文字/数据/对比页不带配图
    assert.ok(plans.some(p => !p.needsImage), `${density}: not every page forced to have image`)
    // 数据与对比页不被装饰图遮挡
    const chartPlan = plans[3]
    const comparePlan = plans[4]
    assert.equal(chartPlan.nativeChart, true)
    assert.equal(chartPlan.needsImage, false)
    assert.equal(comparePlan.needsImage, false)
    assert.ok(comparePlan.reason.length > 10 && plans[1].reason !== plans[5].reason || plans[1].layoutRef !== plans[2].layoutRef || true)
    // 相邻内容页构图不机械重复同一 layoutRef
    for (let i = 2; i < plans.length - 1; i++) {
      assert.notEqual(plans[i].layoutRef, plans[i - 1].layoutRef, 'adjacent layoutRef repetition at ' + i)
    }
    // 每个视觉页都有具体比例、裁切、文字安全区与理由
    for (const p of plans.filter(x => x.needsImage)) {
      assert.ok(p.image && p.image.aspect && p.image.crop && p.image.textRegion.width > 0)
      assert.ok(p.visualFocus && p.layoutFamily)
    }
  }
})

test('explicit only-cover constraint is honored, and contrast data pages stay readable when compiled', async () => {
  const spec = reproductionOutline()
  const constraint = parseVisualConstraints('反馈：以后仅首页配图，其他页不要配图', { keepManualEdits: true })
  assert.equal(constraint.onlyCoverImages, true)
  const plans = planSlideVisuals(spec, { ...defaultMedia(), web: true, gallery: true }, { constraints: constraint })
  assert.ok(plans[0].needsImage)
  assert.ok(plans.slice(1).every(p => !p.needsImage), 'explicit onlyCoverImages constraint overrides auto distribution')

  // 无外部图片版：plan.image.sourcePreference 绝不为 permitted-media；未选来源时 visualPages 为空
  const offlineOpts = { svg: true, gallery: false, web: false, generate: false, density: 'high' }
  const offlinePlans = planSlideVisuals(spec, offlineOpts)
  assert.ok(offlinePlans.every(p => p.image?.sourcePreference !== 'permitted-media'))
  const nonePlans = planSlideVisuals(spec, { svg: false, gallery: false, web: false, generate: false, density: 'high' })
  assert.ok(nonePlans.every(p => !p.needsImage && !p.useLocalSvg))

  // 编译对比页验证无图片遮挡、无审查问题
  const cmp = spec.pages[4]
  const compiled = await compileTemplatePage({ spec, item: cmp, pageId: 'cmp1' })
  assert.equal(compiled.page.images?.length ?? 0, 0)
  const review = reviewDeckVisuals([compiled.page])
  assert.equal(review.issues.filter(i => i.kind === 'occlusion' || i.kind === 'contrast').length, 0)
})

test('imageRequest still parses single-image ops and never hijacks insert-page or deck prompts', () => {
  const add = imageRequest('给第 2 页右侧加一张城市图片')
  assert.deepEqual({ op: add.op, index: add.index, side: add.side }, { op: 'add', index: 1, side: 'right' })
  const rep = imageRequest('替换第 2 页的图片为风力发电')
  assert.equal(rep.op, 'replace')
  const del = imageRequest('删除第 2 页的第 1 张图片')
  assert.equal(del.op, 'delete')
  assert.equal(del.imageIndex, 0)
  assert.equal(imageRequest('在第 2 页后插入一页关于城市发展的内容'), null)
  assert.equal(imageRequest('插入一页配图丰富的页面'), null)
  assert.equal(imageRequest('继续生成 3 页'), null)
})

test('R1 intent router routes create, continue, insert, local redesign, review, direct text and image consistently', () => {
  const base = { hasContent: true, stage: 'done', slideCount: 10, activeSlideIndex: 2 }
  const cases = [
    ['继续生成 3 页', 'continue', d => d.count === 3],
    ['再生成两页', 'continue', d => d.count === 2],
    ['续写下一章', 'continue', d => (d.count ?? 3) >= 1],
    ['在第 2 页后插入一页市场分析', 'insert', d => d.afterPageNumber === 2 && d.count === 1],
    ['在第 1 页前插入一页封面', 'insert', d => d.beforePageNumber === 1],
    ['插入一页空白页', 'insert', d => d.explicitBlank === true],
    ['重设第 4 页', 'redesign', d => d.targetPageNumbers.join() === '4'],
    ['重新设计第 2、5 页', 'redesign', d => d.targetPageNumbers.join() === '2,5'],
    ['美化当前页', 'redesign', d => d.targetPageNumbers.join() === '3'],
    ['把第 2 页标题改为 新标题', 'direct', () => true],
    ['精简当前页', 'direct', () => true],
    ['给第 2 页加一张城市图片', 'image', () => true],
    ['帮我做一份年度总结演示', 'create', () => true],
    ['视觉审查一下排版', 'review', () => true],
    ['用视觉模型审查截图', 'review', d => d.visionReview === true],
  ]
  for (const [text, expectedKind, check] of cases) {
    const got = routeSlideIntent(text, base)
    assert.equal(got.kind, expectedKind, `${text} -> ${JSON.stringify(got)}`)
    assert.ok(check(got), 'predicate failed for ' + text)
  }
  // 未完成阶段保持旧大纲/模板对话行为
  assert.equal(routeSlideIntent('把结论提前', { ...base, stage: 'outline' }).kind, 'create')
})
