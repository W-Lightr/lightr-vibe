// Start Vite, then run node tests/officeSlideBrowser.mjs [port].
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import pptxgen from 'pptxgenjs'
import JSZip from 'jszip'

const deck = new pptxgen()
deck.layout = 'LAYOUT_16x9'
const slide = deck.addSlide()
slide.addText('项目进度', { x: 1, y: 1, w: 4, h: 1, fontSize: 18, bold: true })
slide.addNotes('讲稿')
slide.addTable([['事项', '状态'], ['开发', '完成']], { x: 1, y: 2, w: 4, h: 2 })
slide.addImage({
  data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  x: 6, y: 1, w: 1, h: 1,
})
deck.addSlide().addText('首页', { x: 1, y: 1, w: 4, h: 1 })
const zip = await JSZip.loadAsync(await deck.write({ outputType: 'nodebuffer' }))
const manifest = await zip.file('ppt/presentation.xml').async('string')
const ids = manifest.match(/<p:sldId [^>]+>/g)
assert.equal(ids.length, 2)
zip.file('ppt/presentation.xml', manifest.replace(/<p:sldId [^>]+>/g, () => ids.pop()))
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const tab = await browser.newPage()
  await tab.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  const { slides, legacy } = await tab.evaluate(async base64 => {
    const { importSlides, slidesFromText } = await import('/src/services/officeSlideImport.ts')
    const blob = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))])
    return { ...await importSlides(blob), legacy: slidesFromText('第一张\f第二张') }
  }, await zip.generateAsync({ type: 'base64' }))
  assert.deepEqual(slides.map(s => s.title), ['首页', '项目进度'])
  const content = slides[1]
  assert.equal(content.elements[0].x, 96)
  assert.equal(content.elements[0].bold, true)
  assert.equal(content.notes, '讲稿')
  assert.equal(content.tables[0].cells[1][1], '完成')
  assert.match(content.images[0].src, /^data:image\/png;base64,/)
  assert.equal(legacy.slides.length, 2)
  assert.ok(legacy.skipped.length)
  console.log('Office slide import passed')
} finally {
  await browser.close()
}
