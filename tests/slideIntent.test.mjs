import test from 'node:test'
import assert from 'node:assert/strict'
import { isVisionDenyInstruction, routeSlideIntent } from '../src/views/office/components/slideIntent.ts'
import { parseVisualConstraints } from '../src/views/office/components/slideVisualPlan.ts'

const doneCtx = (over = {}) => ({ hasContent: true, stage: 'done', slideCount: 6, activeSlideIndex: 0, ...over })

test('routeSlideIntent routes post-creation continue/insert/redesign to unified creation instead of ACP', () => {
  const cont = routeSlideIntent('继续生成 3 页', doneCtx())
  assert.equal(cont.kind, 'continue')
  assert.equal(cont.count, 3)

  const contZh = routeSlideIntent('接着写三页', doneCtx())
  assert.equal(contZh.kind, 'continue')
  assert.equal(contZh.count, 3)

  const ins = routeSlideIntent('在第 2 页后插入一页供应链韧性的页面', doneCtx())
  assert.equal(ins.kind, 'insert')
  assert.equal(ins.afterPageNumber, 2)
  assert.equal(ins.count, 1)
  assert.notEqual(ins.explicitBlank, true)

  const red = routeSlideIntent('重设第 1 页', doneCtx())
  assert.equal(red.kind, 'redesign')
  assert.deepEqual(red.targetPageNumbers, [1])

  const redMulti = routeSlideIntent('重新设计第 2、3 页', doneCtx())
  assert.equal(redMulti.kind, 'redesign')
  assert.deepEqual(redMulti.targetPageNumbers, [2, 3])

  // 新建优先于泛化表达，但在 done 阶段不会把普通问题误判为新建
  assert.equal(routeSlideIntent('帮我制作一份季度汇报演示', doneCtx()).kind, 'create')
  assert.equal(routeSlideIntent('这份汇报的核心结论是什么？', doneCtx()).kind, 'direct')
})

test('explicit blank insert preserves blank semantics AND explicit page position', () => {
  const after2 = routeSlideIntent('在第 2 页后插入一页空白页', doneCtx({ activeSlideIndex: 5 }))
  assert.equal(after2.kind, 'insert')
  assert.equal(after2.explicitBlank, true)
  assert.equal(after2.afterPageNumber, 2)
  assert.equal(after2.count, 1)

  const before1 = routeSlideIntent('在第 1 页前插入一张空白幻灯片', doneCtx({ activeSlideIndex: 4 }))
  assert.equal(before1.kind, 'insert')
  assert.equal(before1.explicitBlank, true)
  assert.equal(before1.beforePageNumber, 1)

  const plain = routeSlideIntent('插入一页空白页', doneCtx())
  assert.equal(plain.kind, 'insert')
  assert.equal(plain.explicitBlank, true)
  assert.equal(plain.afterPageNumber, undefined)
  assert.equal(plain.beforePageNumber, undefined)
})

test('precise text edits stay direct even in active creation stages', () => {
  for (const text of ['把第 2 页标题改为 季度运营回顾', '精简当前页', '将第一段改为 重点突破']) {
    const d = routeSlideIntent(text, doneCtx({ stage: 'preview' }))
    assert.equal(d.kind, 'direct', `${text} should be direct`)
  }
  // 同时包含“重设”的指令优先整页重设计，不被“标题改”截获
  assert.equal(routeSlideIntent('重设第 2 页版式', doneCtx()).kind, 'redesign')
})

test('visual constraints only set onlyCoverImages / noExternalImages on explicit user wording', () => {
  const base = { keepManualEdits: true }
  assert.equal(parseVisualConstraints('帮我做一份图文并茂的汇报', base).onlyCoverImages, undefined)
  assert.equal(parseVisualConstraints('只要封面有图，内页简洁', base).onlyCoverImages, true)
  assert.equal(parseVisualConstraints('取消仅封面配图，恢复自动配图', base).onlyCoverImages, undefined)
  assert.equal(parseVisualConstraints('无外部图片，不要使用联网素材', base).noExternalImages, true)
  assert.equal(parseVisualConstraints('允许联网配图', { ...base, noExternalImages: true }).noExternalImages, undefined)
  assert.equal(parseVisualConstraints('封面做得更有视觉冲击力', base).onlyCoverImages, undefined)
})

test('vision screenshot authorization is fail-closed on negation, question, quote and ordinary local review', () => {
  const ctx = doneCtx()
  const denials = [
    '不要用视觉模型审查',
    '不要用视觉模型审查，也别发截图',
    '别用视觉模型复核',
    '禁止把截图发给视觉模型',
    '只做本地检查，不允许发送截图',
    '不允许用视觉模型检查这套 PPT',
    '关闭视觉模型审查',
    '本地规则检查即可，不用视觉模型',
  ]
  for (const text of denials) {
    const d = routeSlideIntent(text, ctx)
    assert.equal(d.kind, 'review', `${text} routes to review`)
    assert.equal(d.visionReview, false, `${text} must not authorize visionReview`)
    assert.equal(d.revokeVisionConsent, true, `${text} must revoke stored vision consent`)
    assert.equal(isVisionDenyInstruction(text), true)
  }

  const questions = [
    '能否用视觉模型检查？',
    '可以用视觉模型审查吗？',
    '能不能把截图发给视觉模型复核',
    '是否允许用视觉模型审查这套演示？',
    '如果用视觉模型审查会怎样？',
  ]
  for (const text of questions) {
    const d = routeSlideIntent(text, ctx)
    assert.equal(d.visionReview, false, `question must not authorize: ${text} -> ${JSON.stringify(d)}`)
    assert.notEqual(d.revokeVisionConsent, true, `question is not a denial instruction: ${text}`)
  }

  const quotes = [
    '他说“用视觉模型审查”，这合理吗？',
    '“用视觉模型审查”是什么意思',
    '有人提到「让视觉模型审查一下」，先不用执行',
    '"请用视觉模型审查" 只是别人给我的例子',
    '他说过「允许发送截图给视觉模型」，别当真',
  ]
  for (const text of quotes) {
    const d = routeSlideIntent(text, ctx)
    assert.notEqual(d.visionReview, true, `quote/reference must never authorize: ${text} -> ${JSON.stringify(d)}`)
  }

  const localReviews = ['视觉审查一下排版', '视觉复核当前页', '排版自检', '检查遮挡和对比度', '检查构图重复情况', '本地规则检查']
  for (const text of localReviews) {
    const d = routeSlideIntent(text, ctx)
    assert.equal(d.kind, 'review')
    assert.equal(d.visionReview, false, `ordinary local review must set visionReview=false explicitly: ${text}`)
  }

  const affirmatives = [
    '用视觉模型审查',
    '用视觉模型审查截图',
    '请用视觉模型复核一下截图',
    '帮我用视觉模型检查第 2 页',
    '让视觉模型审查当前版式',
    '把截图发给视觉模型复核',
    '将本地截图发送给视觉模型',
    '允许发送截图给视觉模型审查',
    '允许视觉模型审查截图',
    '开启视觉模型复核',
    '先用本地规则检查，再用视觉模型审查',
  ]
  for (const text of affirmatives) {
    const d = routeSlideIntent(text, ctx)
    assert.equal(d.kind, 'review')
    assert.equal(d.visionReview, true, `explicit affirmative must authorize this run: ${text} -> ${JSON.stringify(d)}`)
    assert.notEqual(d.revokeVisionConsent, true, `affirmative must not revoke: ${text}`)
  }

  // 创作与精确文字指令不受审查隐私规则干扰
  assert.equal(routeSlideIntent('继续生成 3 页', ctx).kind, 'continue')
  assert.equal(routeSlideIntent('把第 2 页标题改为 季度运营回顾', ctx).kind, 'direct')
})
