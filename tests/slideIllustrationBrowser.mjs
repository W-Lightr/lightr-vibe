// Start Vite, then run node tests/slideIllustrationBrowser.mjs [port] [optional contact sheet path].
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const tab = await browser.newPage({ viewport: { width: 1020, height: 890 } })
  await tab.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><body style="display:grid;grid-template-columns:480px 480px;gap:14px;background:#ddd;padding:14px;margin:0"></body>',
  }))
  await tab.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  const results = await tab.evaluate(async () => {
    const root = '/src/views/office/components/'
    const { illustrationSvg, illustrateSlide, fitSlideImage } = await import(root + 'slideIllustration.ts')
    const { buildDesignedDeck } = await import(root + 'slideDesign.ts')
    const { findSlideTheme } = await import(root + 'slideTheme.ts')
    const { qcSlidePages } = await import(root + 'slideQc.ts')
    const { default: Preview } = await import(root + 'SlidePreview.vue')
    const { createApp } = await import(performance.getEntriesByType('resource').find(r => r.name.includes('/deps/vue.js')).name)
    const spec = {
      topic: '演示',
      pages: ['绿色能源的未来', '人工智能与计算', '城市发展', '探索宇宙', '自然与生活', '山水之间'].map((title, i) => ({
        title, kind: i === 0 ? 'cover' : i === 5 ? 'closing' : 'content',
        subtitle: i === 0 ? '从海岸到山地的风电实践' : '感谢聆听',
        points: [[''], ['不同架构的适用场景', '算力需求与配置建议', '落地应用案例分析'],
          ['聚焦核心商圈的步行体验', '改善公共交通可达性'], ['望远镜的演进', '从地面观测到空间探测'],
          ['植物与土壤的关系', '四季轮转中的生长周期']][i],
        layout: i % 2 ? 'image-left' : 'image-right',
        imageCredit: '测试来源',
      })),
    }
    const results = []
    for (const [i, item] of spec.pages.entries()) {
      spec.theme = findSlideTheme(['business', 'tech', 'minimal', 'indigo', 'forest', 'warm'][i])
      item.imageSrc = await illustrateSlide(spec, i)
      const page = buildDesignedDeck(spec)[i]
      const { issues } = qcSlidePages([page])
      const picture = page.images[0]
      const image = new Image()
      image.src = picture.src
      await image.decode()
      createApp(Preview, { slide: page, width: 480 }).mount(document.body.appendChild(document.createElement('div')))
      results.push({
        size: picture.src.length, issues,
        correct: page.title === item.title && page.elements[0].text === item.title &&
          image.width / image.height === picture.width / picture.height && page.notes.includes(item.imageCredit),
      })
    }
    spec.theme.accent = '"><script>malicious</script>'
    spec.pages[0].title = '<image href="https://invalid.test"/>'
    if (/malicious|invalid.test/.test(illustrationSvg(spec, 0))) throw new Error('unsafe SVG')
    const cropped = new Image()
    cropped.src = await fitSlideImage(spec.pages[1].imageSrc, spec.pages[0])
    await cropped.decode()
    if (cropped.width / cropped.height !== .8) throw new Error('incorrect photo crop')
    await Promise.all([...document.images].map(img => img.decode()))
    return results
  })
  if (process.argv[3]) await tab.screenshot({ path: process.argv[3], fullPage: true })
  console.log(results)
  assert.ok(results.every(r => r.correct && !r.issues.length))
} finally {
  await browser.close()
}
