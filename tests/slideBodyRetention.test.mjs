import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SLIDE_THEMES, findSlideTheme } from '../src/views/office/components/slideTheme.ts'
import { templateChoices } from '../src/views/office/components/slideDesign.ts'
import { defaultMedia, planSlideVisuals } from '../src/views/office/components/slideVisualPlan.ts'
import { aspectNumber, compileTemplatePage, LAYOUT_ASSET_MAP, plannedPictureSize } from '../src/views/office/components/pptMaster.ts'

const mediaWithImage = { ...defaultMedia(), svg: true }
const IMAGE_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const BODY_POINTS = ['基于实时订单动态排产', '缩短计划变更响应时间']
const BODY_PAGE = {
  kind: 'content',
  title: '续写-智能计划排产',
  points: BODY_POINTS,
  imageQuery: 'smart factory dashboard',
}

function baseSpec(theme, pages) {
  return {
    topic: '供应链数字化',
    projectType: '汇报',
    audience: '管理层',
    focus: [],
    theme,
    styleId: theme.styleId ?? 'consulting-decision',
    pages,
  }
}

function deckSpec(theme, extraPages = []) {
  return baseSpec(theme, [
    { kind: 'cover', title: '供应链数字化蓝图', subtitle: '从计划到交付的端到端升级' },
    ...extraPages,
  ])
}

function compactText(page) {
  return page.elements.map(el => el.text ?? '').join('\n').replace(/\s+/g, '')
}

function assertBodyRetained(page, themeKey) {
  const text = compactText(page)
  for (const point of BODY_POINTS) {
    assert.ok(text.includes(point), `${themeKey} keeps body point「${point}」, got ${JSON.stringify(page.elements.map(el => el.text))}`)
  }
  assert.ok(page.elements.some(el => (el.text ?? '').replace(/\s+/g, '').includes(BODY_PAGE.title)), `${themeKey} keeps title`)
}

test('all first-batch themes retain both body points on an image content page after avoiding common layouts', async () => {
  const firstBatch = templateChoices(deckSpec(findSlideTheme('business')), 0)
  assert.deepEqual([...firstBatch.map(theme => theme.key)].sort(), ['business', 'minimal', 'tech', 'warm'])
  const existingLayouts = ['presentation_core:picture_caption', 'presentation_core:editorial_split', 'presentation_core:kpi_dashboard']

  for (const theme of firstBatch) {
    const spec = baseSpec(theme, [BODY_PAGE])
    const plans = planSlideVisuals(spec, mediaWithImage, { existingLayouts })
    const plan = plans[0]
    assert.equal(plan.needsImage, true, `${theme.key} content page keeps planned image`)
    assert.notEqual(plan.layoutRef, 'presentation_core:title_picture', `${theme.key} does not pick bodyless title_picture`)
    assert.ok(LAYOUT_ASSET_MAP[plan.layoutRef]?.pictureSlots > 0, `${theme.key} picks a layout with a real picture slot`)

    const compiled = await compileTemplatePage({
      item: BODY_PAGE,
      spec,
      pageId: `body-${theme.key}`,
      idPrefix: `body-${theme.key}`,
      layoutRef: plan.layoutRef,
      plan,
      theme: spec.theme,
      styleId: spec.styleId,
      localSvgSrc: IMAGE_DATA_URL,
    })
    assertBodyRetained(compiled.page, theme.key)
    assert.ok((compiled.page.images?.length ?? 0) >= 1, `${theme.key} keeps the image slot`)
  }
})

test('first-batch themes keep diverse image slot sizes/aspects while preserving body copy', async () => {
  const firstBatch = templateChoices(deckSpec(findSlideTheme('business')), 0)
  const threePointPage = {
    kind: 'content',
    title: '运营策略三项重点',
    points: ['提效降本', '风险闭环', '客户满意'],
  }
  const refs = []
  const sizes = new Set()
  const aspects = new Set()

  for (const theme of firstBatch) {
    const spec = deckSpec(theme, [threePointPage, BODY_PAGE])
    const plans = planSlideVisuals(spec, mediaWithImage)
    const plan = plans[2]
    assert.equal(plan.needsImage, true, `${theme.key} body image page is planned with an image`)
    assert.notEqual(plan.layoutRef, 'presentation_core:title_picture', `${theme.key} skips bodyless title_picture`)
    const info = LAYOUT_ASSET_MAP[plan.layoutRef]
    assert.ok(info?.pictureSlots > 0, `${theme.key} selected layout has a picture slot`)
    refs.push(plan.layoutRef)
    aspects.add(plan.image?.aspect ?? '')
    const size = plannedPictureSize(plan.layoutRef, aspectNumber(plan.image?.aspect))
    assert.ok(size, `${theme.key} has a planned picture frame`)
    sizes.add(`${Math.round(size.width)}x${Math.round(size.height)}`)

    const compiled = await compileTemplatePage({
      item: BODY_PAGE,
      spec,
      pageId: `diverse-${theme.key}`,
      idPrefix: `diverse-${theme.key}`,
      layoutRef: plan.layoutRef,
      plan,
      theme: spec.theme,
      styleId: spec.styleId,
      localSvgSrc: IMAGE_DATA_URL,
    })
    assertBodyRetained(compiled.page, theme.key)
  }

  assert.ok(new Set(refs).size >= 3, `theme image layouts stay varied: ${refs.join(', ')}`)
  assert.ok(sizes.size >= 3, `theme image frame sizes stay varied: ${[...sizes].join(', ')}`)
  assert.ok(aspects.size >= 2, `theme image aspects stay varied: ${[...aspects].join(', ')}`)
})

test('every theme chooses a real body-capable image layout instead of title_picture for body content', async () => {
  const item = BODY_PAGE
  for (const theme of SLIDE_THEMES) {
    const spec = baseSpec(theme, [item])
    const plans = planSlideVisuals(spec, mediaWithImage)
    const plan = plans[0]
    assert.notEqual(plan.layoutRef, 'presentation_core:title_picture', `${theme.key} avoids title_picture on body page`)
    const compiled = await compileTemplatePage({
      item,
      spec,
      pageId: `all-${theme.key}`,
      idPrefix: `all-${theme.key}`,
      layoutRef: plan.layoutRef,
      plan,
      theme: spec.theme,
      styleId: spec.styleId,
      localSvgSrc: IMAGE_DATA_URL,
    })
    assertBodyRetained(compiled.page, theme.key)
  }
})
