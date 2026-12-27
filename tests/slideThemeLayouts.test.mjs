import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { SLIDE_THEMES, findSlideTheme, themeDesignProfile } from '../src/views/office/components/slideTheme.ts'
import { buildThemeCoverPreview, templateChoices } from '../src/views/office/components/slideDesign.ts'
import { aspectNumber, compileTemplatePage, LAYOUT_ASSET_MAP, plannedPictureSize } from '../src/views/office/components/pptMaster.ts'
import { defaultMedia, planSlideVisuals } from '../src/views/office/components/slideVisualPlan.ts'
import { reviewDeckVisuals } from '../src/views/office/components/slideReview.ts'
import { measureTextHeight } from '../src/views/office/components/slideQc.ts'

const mediaWithImage = { ...defaultMedia(), svg: true }
const mediaNoImage = { svg: false, gallery: false, web: false, generate: false, density: 'medium', noImage: true }

function makeRealPng(width, height, [r, g, b] = [37, 99, 235]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    return c >>> 0
  })
  const crc32 = (buf) => {
    let c = 0xffffffff
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return 'data:image/png;base64,' + Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64')
}

function coverSpec(themeKey = 'business', extraPages = []) {
  return {
    topic: '年度经营分析',
    projectType: '汇报',
    audience: '管理层',
    focus: [],
    theme: findSlideTheme(themeKey),
    styleId: 'consulting-decision',
    pages: [
      { kind: 'cover', title: '年度经营分析', subtitle: '增长与效率复盘' },
      ...extraPages,
    ],
  }
}

function titleSignature(page) {
  const el = page.elements.find(e => /年度经营分析|屋顶光伏|三项|运营/.test(e.text)) ?? page.elements[0]
  return el ? [Math.round(el.x), Math.round(el.y), Math.round(el.width), Math.round(el.fontSize)].join(',') : ''
}

async function compilePlannedCover(spec, pageIndex, plan, assets) {
  const item = spec.pages[pageIndex]
  const size = plan.image?.aspect && LAYOUT_ASSET_MAP[plan.layoutRef]?.pictureSlots > 0
    ? plannedPictureSize(plan.layoutRef, aspectNumber(plan.image.aspect))
    : null
  const pictureAspect = size ? size.width / size.height : undefined
  const compiled = await compileTemplatePage({
    spec,
    item,
    pageId: `gen-${spec.theme.key}-${pageIndex}`,
    idPrefix: `gen-${spec.theme.key}`,
    layoutRef: plan.layoutRef,
    plan,
    ...(pictureAspect ? { pictureAspect } : {}),
    ...(assets ? { assets } : {}),
  })
  return compiled
}

test('theme names/order stay unchanged and every template batch has four distinct real cover compositions', () => {
  assert.deepEqual(SLIDE_THEMES.map(t => t.key), [
    'business', 'tech', 'minimal', 'warm', 'office', 'ember', 'indigo', 'forest', 'cream', 'rose', 'graphite', 'midnight',
  ])
  assert.deepEqual(SLIDE_THEMES.slice(0, 4).map(t => t.name), ['商务深蓝', '科技蓝', '极简白', '暖色活力'])
  for (const theme of SLIDE_THEMES) {
    const profile = themeDesignProfile(theme)
    for (const ref of [...profile.coverImage, ...profile.coverNoImage, ...profile.contentImage, ...profile.contentNoImage]) {
      assert.ok(LAYOUT_ASSET_MAP[ref], `${theme.key} references real manifest layout ${ref}`)
    }
  }

  const spec = coverSpec('business')
  for (let batch = 0; batch < 3; batch++) {
    const choices = templateChoices(spec, batch)
    assert.equal(choices.length, 4)
    const previews = choices.map(theme => ({ theme, page: buildThemeCoverPreview(spec, theme, mediaWithImage) }))
    const refs = previews.map(p => p.page.design?.layoutRef)
    assert.equal(new Set(refs).size, 4, `batch ${batch} real layouts must differ: ${refs.join(', ')}`)
    assert.equal(new Set(previews.map(p => titleSignature(p.page))).size, 4, `batch ${batch} title positions/sizes must differ: ${previews.map(p => titleSignature(p.page)).join(' | ')}`)
    for (const { theme, page } of previews) {
      assert.equal(page.design?.layoutRef && LAYOUT_ASSET_MAP[page.design.layoutRef]?.pictureSlots > 0, true)
      assert.equal(page.background.toLowerCase(), theme.background.toLowerCase(), `${theme.key} preview keeps true theme background`)
      assert.equal(page.images?.length, 1, `${theme.key} preview keeps local image slot`)
      assert.match(page.images[0].src, /^data:image\/svg\+xml/)
    }
  }
})

test('first-screen four themes have clearly distinct cover geometry, title placement, decorations and true light/dark backgrounds', async () => {
  const spec = coverSpec('business')
  const choices = templateChoices(spec, 0)
  assert.deepEqual([...choices.map(t => t.key)].sort(), ['business', 'minimal', 'tech', 'warm'])
  for (const theme of choices) {
    assert.equal(theme.name, SLIDE_THEMES.find(t => t.key === theme.key)?.name)
  }
  const previews = choices.map(theme => ({ theme, page: buildThemeCoverPreview(spec, theme, mediaWithImage) }))

  const byKey = Object.fromEntries(previews.map(p => [p.theme.key, p.page]))
  assert.equal(byKey.minimal.background.toLowerCase(), '#ffffff', '极简白必须是真白底')
  assert.equal(byKey.warm.background.toLowerCase(), '#fff8f0', '暖色活力必须是浅暖底')
  assert.equal(byKey.business.background.toLowerCase(), '#0b2545')
  assert.equal(byKey.tech.background.toLowerCase(), '#071a33')
  assert.equal(byKey.business.design.layoutRef, 'editorial_bleed:split_bleed')
  assert.equal(byKey.tech.design.layoutRef, 'editorial_bleed:hero_full')
  assert.equal(byKey.minimal.design.layoutRef, 'presentation_core:picture_caption')
  assert.equal(byKey.warm.design.layoutRef, 'presentation_core:editorial_split')

  const imageAreas = previews.map(({ page }) => {
    const im = page.images[0]
    return (im.width * im.height) / (960 * 540)
  })
  assert.equal(new Set(imageAreas.map(v => Math.round(v * 100))).size, 4, `image/text ratios must differ: ${imageAreas.join(', ')}`)
  for (const { theme, page } of previews) {
    const accentShapes = (page.shapes ?? []).filter(s => s.fill.toLowerCase() === theme.accent.toLowerCase())
    assert.ok(accentShapes.length >= 1, `${theme.key} has editable native theme decoration`)
    const review = reviewDeckVisuals([page])
    assert.deepEqual(review.issues.filter(i => i.kind === 'contrast' || i.kind === 'occlusion'), [], `${theme.key} preview readable`)
  }
  const illustrationSrcs = new Set(previews.map(p => p.page.images[0].src))
  assert.equal(illustrationSrcs.size, 4, 'same outline uses different theme illustrations, not one identical cover bitmap')
})

test('preview and generated pages share planned layout, background, image box and no-image theme fallback without leaks', async () => {
  const png = makeRealPng(16, 16)
  for (const theme of templateChoices(coverSpec(), 0)) {
    const spec = coverSpec(theme.key)
    spec.theme = theme
    spec.styleId = theme.styleId ?? 'consulting-decision'
    const preview = buildThemeCoverPreview(spec, theme, mediaWithImage)
    const plans = planSlideVisuals(spec, mediaWithImage)
    const plan = plans[0]
    assert.equal(plan.needsImage, true)
    assert.equal(plan.layoutRef, preview.design.layoutRef, `${theme.key} preview uses same planned layout`)
    assert.equal(plan.image?.sourcePreference, 'local-svg')

    const generated = (await compilePlannedCover(spec, 0, plan, { main: { src: png, credit: '测试配图' } })).page
    assert.equal(generated.design.layoutRef, preview.design.layoutRef)
    assert.equal(generated.background.toLowerCase(), preview.background.toLowerCase())
    assert.equal(generated.images.length, 1)
    const bim = preview.images[0]
    const gim = generated.images[0]
    for (const field of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(bim[field] - gim[field]) < 0.02, `${theme.key} ${field} preview/generated match: ${bim[field]} vs ${gim[field]}`)
    }
    assert.equal(generated.elements[0].text, preview.elements[0].text)
    assert.ok(!/ppt-master|skills[\\/]ppt-master|editorial_bleed|presentation_core|55c6df11/i.test(generated.notes ?? ''), 'visible notes hide internal template info')
    assert.ok(!JSON.stringify(generated).includes('{{'))

    // 无图版本：沿用同一套主题规则换到非图片模板，不强制黑底、不留图槽
    const previewOff = buildThemeCoverPreview(spec, theme, mediaNoImage)
    const plansOff = planSlideVisuals(spec, mediaNoImage)
    const planOff = plansOff[0]
    assert.equal(planOff.needsImage, false)
    assert.equal(previewOff.images?.length ?? 0, 0)
    assert.equal(LAYOUT_ASSET_MAP[previewOff.design.layoutRef].pictureSlots, 0)
    assert.equal(previewOff.background.toLowerCase(), theme.background.toLowerCase())
    assert.notEqual(previewOff.design.layoutRef, preview.design.layoutRef)
    const generatedOff = (await compilePlannedCover(spec, 0, planOff)).page
    assert.equal(generatedOff.design.layoutRef, previewOff.design.layoutRef)
    assert.equal(generatedOff.images?.length ?? 0, 0)
    assert.equal(generatedOff.background.toLowerCase(), theme.background.toLowerCase())
    assert.ok(generatedOff.elements.some(e => e.text.includes('年度经营分析')))
    assert.deepEqual(reviewDeckVisuals([generatedOff]).issues.filter(i => i.kind === 'contrast' || i.kind === 'occlusion'), [])
  }

  const offRefs = templateChoices(coverSpec(), 0).map(theme => buildThemeCoverPreview(coverSpec(theme.key), theme, mediaNoImage).design.layoutRef)
  assert.equal(new Set(offRefs).size, 4, `no-image covers also vary by theme: ${offRefs.join(', ')}`)
})

test('inner content pages vary by theme in image ratio, text layout and readable color on both light and dark themes', async () => {
  const png = makeRealPng(16, 16)
  const imagePage = {
    kind: 'content',
    title: '屋顶光伏与厂区储能场景',
    points: ['厂区屋顶铺设分布式光伏板', '配套储能系统平抑用电峰值'],
    imageQuery: 'factory solar roof city',
  }
  const threePointPage = {
    kind: 'content',
    title: '运营策略三项重点',
    points: ['提效降本', '风险闭环', '客户满意'],
  }
  const imageRefs = []
  const textRefs = []
  for (const theme of templateChoices(coverSpec(), 0)) {
    const spec = coverSpec(theme.key, [threePointPage, imagePage])
    spec.theme = theme
    spec.styleId = theme.styleId ?? 'consulting-decision'
    const plans = planSlideVisuals(spec, mediaWithImage)
    const textPlan = plans[1]
    assert.equal(textPlan.needsImage, false, `${theme.key} short text page stays image-free`)
    const textPage = (await compilePlannedCover(spec, 1, textPlan)).page
    assert.equal(textPage.design.layoutRef, textPlan.layoutRef)
    assert.equal(textPage.images?.length ?? 0, 0)
    assert.equal(textPage.background.toLowerCase(), theme.background.toLowerCase())
    const allText = textPage.elements.map(e => e.text).join('\n')
    const compactText = allText.replace(/\s+/g, '')
    assert.ok(compactText.includes('运营策略三项重点'), `${theme.key} title text: ${JSON.stringify(allText)}`)
    assert.ok(compactText.includes('提效降本'), `${theme.key} body text: ${JSON.stringify(allText)}`)
    const bodyEl = textPage.elements.find(e => !e.text.replace(/\s+/g, '').includes('运营策略三项重点'))
    assert.ok(bodyEl, `${theme.key} no-image content keeps visible body copy`)
    assert.ok(measureTextHeight(bodyEl) > 0)
    assert.deepEqual(reviewDeckVisuals([textPage]).issues.filter(i => i.kind === 'contrast' || i.kind === 'occlusion'), [])
    textRefs.push(`${textPage.design.layoutRef}|${titleSignature(textPage)}|${Math.round(bodyEl.x)},${Math.round(bodyEl.y)},${Math.round(bodyEl.fontSize)}`)

    const imagePlan = plans[2]
    assert.equal(imagePlan.needsImage, true, `${theme.key} image content planned`)
    const generated = (await compilePlannedCover(spec, 2, imagePlan, { main: { src: png, credit: '测试配图' } })).page
    assert.equal(generated.design.layoutRef, imagePlan.layoutRef)
    assert.equal(generated.images.length, 1)
    assert.equal(generated.background.toLowerCase(), theme.background.toLowerCase())
    assert.deepEqual(reviewDeckVisuals([generated]).issues.filter(i => i.kind === 'contrast' || i.kind === 'occlusion'), [])
    imageRefs.push(generated.design.layoutRef)
  }
  assert.equal(new Set(imageRefs).size, 4, `content image compositions vary across themes: ${imageRefs.join(', ')}`)
  assert.equal(new Set(textRefs.map(s => s.split('|')[0])).size, 4, `no-image content templates vary across themes: ${textRefs.join(' | ')}`)
  assert.equal(new Set(textRefs).size, 4, 'content text geometry/typography varies across themes')
})
