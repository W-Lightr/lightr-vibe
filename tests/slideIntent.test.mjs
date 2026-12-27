import test from 'node:test'
import assert from 'node:assert/strict'
import { IMAGE_SOURCE_QUESTION, isVisionDenyInstruction, parseImageSourceReply, routeSlideIntent } from '../src/views/office/components/slideIntent.ts'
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

test('image source independent step parser supports multi-select, explicit none, exclusions, availability gates and rejects bypass', () => {
  assert.equal(IMAGE_SOURCE_QUESTION, '这份 PPT 的图片从哪里来？')
  const bothAvail = { gallery: true, generate: true }
  const noneAvail = { gallery: false, generate: false }

  const multi = parseImageSourceReply('SVG 插画和联网配图', bothAvail)
  assert.equal(multi.kind, 'sources')
  assert.deepEqual({ svg: multi.media.svg, web: multi.media.web, gallery: multi.media.gallery, generate: multi.media.generate, noImage: multi.media.noImage },
    { svg: true, web: true, gallery: false, generate: false, noImage: undefined })

  const svgGallery = parseImageSourceReply('用我的图库加本地 SVG', bothAvail)
  assert.equal(svgGallery.kind, 'sources')
  assert.equal(svgGallery.media.gallery, true)
  assert.equal(svgGallery.media.svg, true)

  const genOk = parseImageSourceReply('AI 生图', { gallery: false, generate: true })
  assert.equal(genOk.kind, 'sources')
  assert.equal(genOk.media.generate, true, 'configured AI generation allowed on explicit choice')
  const genBlocked = parseImageSourceReply('AI 生图', { gallery: false, generate: false })
  assert.equal(genBlocked.kind, 'unavailable', 'unconfigured AI generation never enabled')
  assert.ok(genBlocked.reason.includes('不会启用计费生图'))

  const galleryBlocked = parseImageSourceReply('我的图库', { gallery: false, generate: false })
  assert.equal(galleryBlocked.kind, 'unavailable')

  for (const text of ['不配图', '不要图片，纯文字就好', '明确不配图', '纯文字版式']) {
    const r = parseImageSourceReply(text, bothAvail)
    assert.equal(r.kind, 'sources', `${text} accepted as explicit no-image`)
    assert.equal(r.media.noImage, true)
    assert.ok(!r.media.svg && !r.media.web && !r.media.gallery && !r.media.generate)
  }

  const excl = parseImageSourceReply('不要联网配图，用本地 SVG 插画', bothAvail)
  assert.equal(excl.kind, 'sources')
  assert.equal(excl.media.svg, true)
  assert.equal(excl.media.web, false, 'exclusion prevents web image search from being enabled')

  for (const text of ['直接生成', '开始生成', '确认继续', '确认', '跳过', '继续']) {
    const r = parseImageSourceReply(text, bothAvail)
    assert.equal(r.kind, 'bypass', `${text} must be treated as bypass attempt, got ${JSON.stringify(r)}`)
  }
  assert.equal(parseImageSourceReply('随便说说', bothAvail).kind, 'invalid')

  // imagesource 阶段在 routeSlideIntent 中也属于活跃创作阶段，不落入 direct ACP
  assert.equal(routeSlideIntent('联网配图', { hasContent: true, stage: 'imagesource', slideCount: 3, activeSlideIndex: 0 }).kind, 'create')
})

test('parseImageSourceReply only accepts explicit affirmative choices or bare source lists; questions/vague stay, negations never enable', () => {
  // 即使图库与生图渠道全部已配置可用，疑问/犹豫/纯否定也绝不能开启来源
  const allAvail = { gallery: true, generate: true }

  // 1) 问题、疑问、费用询问：留在选择步骤（kind !== 'sources'），不开启任何来源
  for (const text of ['AI 生图收费吗？', 'AI 生图要多少钱', '联网配图安全吗', '图库里的图能商用吗？', '不配图吗？', '能不能用 AI 生图？']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.notEqual(r.kind, 'sources', `question must not enable sources: ${text} -> ${JSON.stringify(r)}`)
  }

  // 2) 犹豫、模糊、推脱给助手决定：留在选择步骤
  for (const text of ['我犹豫要不要用 AI 生图', '也许可以用联网配图', '不确定用不用图库', '你看着办', '都可以', '考虑一下生图']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.notEqual(r.kind, 'sources', `hesitant/vague must stay: ${text} -> ${JSON.stringify(r)}`)
  }

  // 3) 纯否定/“不用付费生图”：被否定来源绝不开启，且留在选择步骤（不能静默当作不配图确认，也不能开启其他默认来源）
  for (const text of ['不用付费生图', '不要使用 AI 生图', '不要用图库', '不想联网', '不要用 SVG']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.notEqual(r.kind, 'sources', `pure negation without positive must stay: ${text} -> ${JSON.stringify(r)}`)
    assert.ok(r.reason.length > 0)
  }

  // 4) 混合否定 + 明确肯定：只取明确肯定项，否定项绝不被关键词命中重新开启
  const m1 = parseImageSourceReply('不要使用 AI 生图，只用 SVG', allAvail)
  assert.equal(m1.kind, 'sources')
  assert.deepEqual({ svg: m1.media.svg, generate: m1.media.generate, web: m1.media.web, gallery: m1.media.gallery },
    { svg: true, generate: false, web: false, gallery: false })

  const m2 = parseImageSourceReply('不想联网，用我的图库', allAvail)
  assert.equal(m2.kind, 'sources')
  assert.deepEqual({ svg: m2.media.svg, generate: m2.media.generate, web: m2.media.web, gallery: m2.media.gallery },
    { svg: false, generate: false, web: false, gallery: true })

  const m3 = parseImageSourceReply('不要用图库，用联网配图和 SVG', allAvail)
  assert.equal(m3.kind, 'sources')
  assert.deepEqual({ svg: m3.media.svg, generate: m3.media.generate, web: m3.media.web, gallery: m3.media.gallery },
    { svg: true, generate: false, web: true, gallery: false })

  const m4 = parseImageSourceReply('不用付费生图，只用 SVG 插画', allAvail)
  assert.equal(m4.kind, 'sources')
  assert.equal(m4.media.generate, false)
  assert.equal(m4.media.svg, true)

  const m4b = parseImageSourceReply('不要用图库，SVG', allAvail)
  assert.equal(m4b.kind, 'sources')
  assert.equal(m4b.media.gallery, false)
  assert.equal(m4b.media.svg, true)

  const m5 = parseImageSourceReply('不使用我的图库，也不要 AI 生图，请用 SVG', allAvail)
  assert.equal(m5.kind, 'sources')
  assert.deepEqual({ svg: m5.media.svg, generate: m5.media.generate, gallery: m5.media.gallery },
    { svg: true, generate: false, gallery: false })

  // 5) 模糊裸关键词提及（不是来源名列表，也不是明确肯定短语）不开启来源
  for (const text of ['AI 生图的好处', '图库在哪里', '说到联网，我想起来还有别的要改']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.notEqual(r.kind, 'sources', `non-affirmative mention must not enable: ${text}`)
  }

  // 6) 正常选择路径保持可用：纯来源名列表、多选、不配图、排除后只选保留项
  for (const text of ['SVG', '联网配图', 'AI 生图', '我的图库', 'SVG、图库、联网', 'SVG 插画和联网配图']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.equal(r.kind, 'sources', `normal list should pass: ${text} -> ${JSON.stringify(r)}`)
  }
  const noneR = parseImageSourceReply('不配图', allAvail)
  assert.equal(noneR.kind === 'sources' && noneR.media.noImage, true)
})

test('parseImageSourceReply strict complete clauses: negation covers whole clause; trailing negation, conditional and options never authorize', () => {
  const allAvail = { gallery: true, generate: true }

  // 否定分句内的所有来源全部排除，只取另一肯定分句的明确来源
  const negAll = parseImageSourceReply('不要联网和AI生图，只用SVG', allAvail)
  assert.equal(negAll.kind, 'sources')
  assert.deepEqual({ svg: negAll.media.svg, gallery: negAll.media.gallery, web: negAll.media.web, generate: negAll.media.generate },
    { svg: true, gallery: false, web: false, generate: false })

  // 无对象否定不得回指前一分句授权
  for (const text of ['AI 生图，不要用', 'AI 生图，不要']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.equal(r.kind, 'invalid', `trailing negation must stay invalid: ${text} -> ${JSON.stringify(r)}`)
  }

  // 条件句与选项都不得授权，等待用户明确确认
  for (const text of ['如果要用AI生图怎么操作', '如果要用 AI 生图', 'SVG 或 AI 生图', 'SVG 或者 AI 生图', '用 SVG 还是 AI 生图']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.equal(r.kind, 'invalid', `conditional/option must stay invalid: ${text} -> ${JSON.stringify(r)}`)
  }

  // 未知片段不得被部分匹配为肯定来源
  for (const text of ['用 SVG 可能还要联网', 'AI 生图随便', 'SVG 和 图库 之外的其他来源']) {
    const r = parseImageSourceReply(text, allAvail)
    assert.equal(r.kind, 'invalid', `unknown/partial mention must not authorize: ${text} -> ${JSON.stringify(r)}`)
  }
})
