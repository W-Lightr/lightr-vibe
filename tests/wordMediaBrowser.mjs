// Run against pnpm dev with node tests/wordMediaBrowser.mjs [port].
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } })
  page.setDefaultTimeout(12000)
  await page.addInitScript(() => {
    window.SpeechRecognition = class {
      start() { this.onstart() }
      stop() {
        this.onresult({ results: [{ isFinal: true, 0: { transcript: '整理目录' } }] })
        this.onend()
      }
      abort() {}
    }
  })
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office', { timeout: 90000 })
  await page.locator('[data-drag-region]').first().waitFor()
  const mic = page.getByRole('button', { name: '语音输入' })
  for (const [label, placeholder] of [['新建表格', /整理的数据/], ['新建演示', /生成的演示内容/]]) {
    await page.getByTitle('新建标签').click()
    await page.getByText(label, { exact: true }).filter({ visible: true }).last().click()
    const draft = page.getByPlaceholder(placeholder)
    await draft.fill('请')
    await mic.click()
    await page.getByRole('button', { name: /停止录音/ }).click()
    assert.equal(await draft.inputValue(), '请整理目录')
    await mic.click()
    await page.keyboard.press('Escape')
    await mic.waitFor()
    assert.equal(await draft.inputValue(), '请整理目录')
  }
  await page.keyboard.press('Control+n')
  const doc = page.locator('.doc-editor:visible')
  await doc.waitFor()
  const input = page.getByPlaceholder(/描述修改/)
  await input.fill('请')
  const selector = page.getByRole('combobox', { name: '当前文件 Agent' })
  const panel = page.locator('aside').filter({ has: input })
  for (const width of [360, 300]) {
    await panel.evaluate((el, width) => {
      el.style.transition = 'none'
      el.style.width = width + 'px'
    }, width)
    const box = await selector.boundingBox()
    const button = await mic.boundingBox()
    assert.ok(box.x + box.width + 7 <= button.x, `Agent selector overlaps microphone at ${width}px`)
  }
  await panel.evaluate(el => {
    el.style.removeProperty('width')
    el.style.removeProperty('transition')
  })
  await mic.click()
  await page.getByRole('button', { name: /停止录音/ }).click()
  assert.equal(await input.inputValue(), '请整理目录')
  await mic.click()
  await page.keyboard.press('Escape')
  await mic.waitFor()
  assert.equal(await input.inputValue(), '请整理目录')

  const imgData = await doc.evaluate(async el => {
    const { imageBaseline } = await import('/src/views/office/editor/WordImages.ts')
    const { buildDocxBlob } = await import('/src/services/officeDocx.ts')
    const { importDocx } = await import('/src/services/officeDocxImport.ts')
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 120
    canvas.getContext('2d').fillRect(0, 0, 240, 120)
    const src = canvas.toDataURL()
    const content = { type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'inlineImage', attrs: { src, width: 240, height: 120 } },
    ] }] }
    window.roundTrip = async content => importDocx(await buildDocxBlob({ title: '测试', content }))
    const parsed = await window.roundTrip(content)
    window.baseline = imageBaseline(parsed.content)
    el.editor.commands.setContent(parsed.content)
    el.editor.state.doc.check()
    return src.split(',')[1]
  })
  const pic = doc.locator('img[src^="data:"]').first()
  await pic.click()
  const bar = page.getByRole('toolbar', { name: '图片编辑' })
  await bar.waitFor()
  const handle = doc.locator('[data-resize-handle="bottom-right"]').first()
  await handle.waitFor()
  const rect = await handle.boundingBox()
  await page.mouse.move(rect.x + 5, rect.y + 5)
  await page.mouse.down()
  await page.mouse.move(rect.x + 65, rect.y + 35, { steps: 6 })
  await page.mouse.up()
  const result = await doc.evaluate(async el => {
    const { imageBaseline, imagePatches } = await import('/src/views/office/editor/WordImages.ts')
    const json = el.editor.getJSON()
    return [imagePatches(json, window.baseline), imageBaseline((await window.roundTrip(json)).content)]
  })
  assert.equal(result[0][0].op, 'set_image_size')
  assert.ok(result[1][0].width > 240)
  assert.equal(result[1][0].width, 2 * result[1][0].height)
  const chooser = page.waitForEvent('filechooser')
  await bar.getByText('替换图片').click()
  await (await chooser).setFiles({ name: 'new.png', mimeType: 'image/png', buffer: Buffer.from(imgData, 'base64') })
  await page.waitForFunction(() => document.querySelector('.doc-editor img[alt="new.png"]'))
  await bar.getByText('删除图片').click()
  assert.equal(await pic.count(), 0)
  await doc.evaluate(el => el.editor.commands.undo())
  await pic.waitFor()
  await doc.evaluate(el => el.editor.commands.setContent('<p>测试</p>'))
  await doc.evaluate((el, data) => el.editor.commands.setImage({
    src: 'data:image/png;base64,' + data, width: 240, height: 120,
  }), imgData)
  await pic.click()
  await bar.waitFor()
} finally {
  await browser.close()
}
