// Run after pnpm dev. Mount the real template gallery and verify distinct themes, bright minimal background and distinct compositions.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const screenshotPath = join(tmpdir(), 'lightr-ppt-gallery.png')
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 760 }, deviceScaleFactor: 2 })
  page.on('pageerror', error => console.error(error))
  await page.route('**/office', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  await page.evaluate(async () => {
    await import('/src/assets/main.css')
    const base = '/src/views/office/components/'
    const { default: Card } = await import(base + 'SlideCreationCard.vue')
    const { findSlideTheme } = await import(base + 'slideTheme.ts')
    const { recommendedDesign } = await import(base + 'slideDesign.ts')
    const { createApp, h } = await import(performance.getEntriesByType('resource').find(r => r.name.includes('/deps/vue.js')).name)
    const theme = findSlideTheme('tech')
    const spec = {
      topic: '全新SUV产品发布会',
      projectType: '产品发布',
      audience: '媒体与用户',
      focus: [],
      theme,
      styleId: 'consulting-decision',
      pages: [{
        kind: 'cover',
        title: '全新SUV产品发布会',
        subtitle: '全新登场 · 智享出行',
      }],
    }
    const media = { svg: false, gallery: false, web: false, generate: false, density: 'medium' }
    const host = document.body.appendChild(document.createElement('div'))
    host.id = 'template-gallery-host'
    host.style.cssText = 'width:360px;'
    const events = []
    const app = createApp({
      render: () => h(Card, {
        spec,
        stage: 'template',
        busy: false,
        progress: 0,
        note: '',
        samples: [],
        error: '',
        media,
        onAction: (name, chosen) => events.push([name, chosen?.key]),
      }),
    })
    app.mount(host)
    window.__templateGallery = { spec, media, events, recommended: recommendedDesign(spec) }
  })
  await page.evaluate(() => document.fonts.ready)
  const card = page.locator('[data-slide-stage="template"]')
  await card.waitFor()
  await page.waitForFunction(() => document.querySelectorAll('[data-template-grid] [data-theme-key]').length === 4)
  const data = await page.evaluate(() => {
    const round = value => Math.round(value * 10000) / 10000
    const readNumber = (value, fallback) => {
      const parsed = parseFloat(value)
      return Number.isFinite(parsed) ? parsed : fallback
    }
    const previewRoot = document.querySelector('[data-slide-stage="template"]')
    const grid = previewRoot?.querySelector('[data-template-grid]')
    const info = window.__templateGallery
    const previews = [...(grid?.querySelectorAll('[data-theme-key]') ?? [])].map(button => {
      const key = button.getAttribute('data-theme-key') ?? ''
      const preview = button.querySelector('.slide-preview')
      if (!preview) return { key, name: '', recommended: false, missing: true }
      const previewStyle = getComputedStyle(preview)
      const rootWidth = readNumber(preview.style.width, readNumber(previewStyle.width, preview.offsetWidth || 960))
      const rootHeight = readNumber(preview.style.height, readNumber(previewStyle.height, preview.offsetHeight || 540))
      const boxOf = element => {
        const style = getComputedStyle(element)
        const x = readNumber(element.style.left, readNumber(style.left, element.offsetLeft))
        const y = readNumber(element.style.top, readNumber(style.top, element.offsetTop))
        const width = readNumber(element.style.width, readNumber(style.width, element.offsetWidth))
        const height = readNumber(element.style.height, readNumber(style.height, element.offsetHeight))
        return {
          x: round(x / rootWidth),
          y: round(y / rootHeight),
          w: round(width / rootWidth),
          h: round(height / rootHeight),
        }
      }
      const targetTitle = '全新SUV产品发布会'
      const normalizeText = value => (value ?? '').replace(/\s+/g, '')
      const textElements = [...preview.querySelectorAll('.preview-text')]
      const matchedTitle = textElements.find(element => normalizeText(element.textContent).includes(targetTitle))
      const titleElement = matchedTitle ?? textElements
        .slice()
        .sort((a, b) => parseFloat(getComputedStyle(b).fontSize) - parseFloat(getComputedStyle(a).fontSize))[0]
      const shapes = [...preview.querySelectorAll('.preview-shape')]
        .map(boxOf)
        .sort((a, b) => a.y - b.y || a.x - b.x || a.w - b.w || a.h - b.h)
      const spans = [...button.querySelectorAll('span')]
      return {
        key,
        name: button.querySelector('span')?.textContent?.replace('推荐', '').trim() ?? '',
        label: button.innerText.replace(/\s+/g, ' ').trim(),
        recommended: spans.some(span => span.textContent?.trim() === '推荐'),
        background: previewStyle.backgroundColor,
        titleFound: Boolean(matchedTitle),
        title: titleElement ? boxOf(titleElement) : null,
        shapes,
        imageCount: preview.querySelectorAll('.preview-image, img').length,
      }
    })
    return {
      stage: previewRoot?.getAttribute('data-slide-stage') ?? '',
      cardWidth: previewRoot?.getBoundingClientRect().width ?? 0,
      gridDisplay: grid ? getComputedStyle(grid).display : '',
      devicePixelRatio: window.devicePixelRatio,
      specTheme: {
        key: info.spec.theme.key,
        name: info.spec.theme.name,
        background: info.spec.theme.background,
      },
      recommended: info.recommended,
      media: {
        svg: info.media.svg,
        gallery: info.media.gallery,
        web: info.media.web,
        generate: info.media.generate,
      },
      previews,
    }
  })

  await card.screenshot({ path: screenshotPath })
  assert.ok(statSync(screenshotPath).size > 0, 'screenshot should be written')
  console.log('screenshot:', screenshotPath)
  console.log('spec theme:', data.specTheme.key, data.specTheme.name, data.specTheme.background)
  console.log('recommended:', data.recommended.key, data.recommended.reason)
  for (const item of data.previews) {
    console.log(`theme ${item.key} (${item.name}) background=${item.background}`)
  }

  const brightnessOf = color => {
    const rgb = color.match(/rgba?\(([^)]+)\)/)
    let channels
    if (rgb) {
      channels = rgb[1].split(',').slice(0, 3).map(value => parseFloat(value))
    } else {
      const hex = color.match(/^#([0-9a-f]{6})$/i)
      assert.ok(hex, '无法解析背景色: ' + color)
      channels = [0, 2, 4].map(index => parseInt(hex[1].slice(index, index + 2), 16))
    }
    const [r, g, b] = channels
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  }
  const titleDistance = (a, b) => !a.title || !b.title
    ? 0
    : Math.max(Math.abs(a.title.x - b.title.x), Math.abs(a.title.y - b.title.y))
  const shapeDistance = (a, b) => {
    if (a.shapes.length !== b.shapes.length) return 1
    let max = 0
    for (let i = 0; i < a.shapes.length; i++) {
      for (const field of ['x', 'y', 'w', 'h']) {
        max = Math.max(max, Math.abs(a.shapes[i][field] - b.shapes[i][field]))
      }
    }
    return max
  }

  assert.equal(data.devicePixelRatio, 2)
  assert.equal(data.stage, 'template')
  assert.equal(data.gridDisplay, 'grid')
  assert.ok(Math.abs(data.cardWidth - 360) < 0.5, `card should be 360px wide, got ${data.cardWidth}`)
  assert.equal(data.recommended.key, 'tech')
  assert.deepEqual(data.media, { svg: false, gallery: false, web: false, generate: false })
  assert.equal(data.previews.length, 4, 'first screen should render four templates')
  const keys = data.previews.map(item => item.key)
  assert.equal(new Set(keys).size, 4, 'first screen themes must be distinct: ' + keys.join(', '))
  assert.equal(data.previews[0].key, 'tech')
  assert.equal(data.previews[0].recommended, true)
  assert.match(data.previews[0].label, /科技蓝/)
  assert.ok(data.previews.every(item => !item.missing && item.titleFound && item.title && item.imageCount === 0), 'each preview should render a title without image assets')

  const minimal = data.previews.find(item => item.key === 'minimal')
  assert.ok(minimal, 'minimal theme must be on the first screen')
  const minimalBrightness = brightnessOf(minimal.background)
  assert.ok(minimalBrightness > 0.85, `极简白底色应足够亮，实际 ${minimal.background} (${minimalBrightness.toFixed(3)})`)

  const titlePositions = data.previews.map(item => `${item.key}:${item.title.x},${item.title.y}`)
  const shapeLayouts = data.previews.map(item => `${item.key}:${item.shapes.length}`)
  for (let i = 0; i < data.previews.length; i++) {
    for (let j = i + 1; j < data.previews.length; j++) {
      const a = data.previews[i]
      const b = data.previews[j]
      const titleDelta = titleDistance(a, b)
      const shapeDelta = shapeDistance(a, b)
      assert.ok(
        Math.max(titleDelta, shapeDelta) >= 0.06,
        `${a.key} 与 ${b.key} 首屏构图过于相似：titleDelta=${titleDelta.toFixed(3)}, shapeDelta=${shapeDelta.toFixed(3)}, ` +
        JSON.stringify({ titlePositions, shapeLayouts, [a.key]: { title: a.title, shapes: a.shapes }, [b.key]: { title: b.title, shapes: b.shapes } }),
      )
    }
  }
  console.log('template gallery browser checks passed')
} finally {
  await browser.close()
}
