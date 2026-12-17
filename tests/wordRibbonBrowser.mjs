// Run against pnpm dev with node tests/wordRibbonBrowser.mjs [port].
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  await page.locator('.office-home, [data-drag-region]').first().waitFor()
  await page.keyboard.press('Control+n')
  const doc = page.locator('.doc-editor:visible')
  await doc.waitFor()
  const value = title => page.locator('.picker-trigger[title="' + title + '"]:visible').innerText()
  const select = async (from, to) => {
    await doc.evaluate((el, range) => el.editor.commands.setTextSelection(range), { from, to })
    return [await value('字体'), await value('字号')]
  }
  await doc.evaluate(el => el.editor.commands.setContent(
    '<p>正文<span style="font-family:SimSun;font-size:16px">中文</span>'
    + '<span style="font-family:SimHei;font-size:12pt">黑体</span>'
    + '<span style="font-family:SimHei;font-size:14pt">四号</span></p>',
  ))
  const plain = await select(1, 3)
  assert.notEqual(plain[0], '字体')
  assert.notEqual(plain[1], '字号')
  assert.deepEqual(await select(3, 5), ['宋体', '小四'])
  assert.deepEqual(await select(4, 4), ['宋体', '小四'])
  assert.deepEqual(await select(3, 7), ['混合', '小四'])
  assert.deepEqual(await select(5, 9), ['黑体', '混合'])
  assert.deepEqual(await select(7, 9), ['黑体', '四号'])
  await doc.evaluate(el => el.editor.commands.unsetAllMarks())
  assert.deepEqual(await select(7, 9), plain)
} finally {
  await browser.close()
}
