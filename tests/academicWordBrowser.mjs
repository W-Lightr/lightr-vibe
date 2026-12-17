// Run against pnpm dev with node tests/academicWordBrowser.mjs [port].
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  await page.locator('.office-home, [data-drag-region]').first().waitFor()
  await page.keyboard.press('Control+n')
  const doc = page.locator('.doc-editor:visible')
  await doc.waitFor()
  const logo = page.locator('img[alt="Lightr"]:visible').first()
  await logo.waitFor()
  assert(await logo.evaluate(img => img.naturalWidth > 0 && img.src.includes('/icons/icon.png')))
  const styles = await doc.evaluate(el => {
    const editor = el.editor
    const content = ['title', 'h1', 'h2', 'h3', 'body'].map((academicRole, index) => ({
      type: index === 4 ? 'paragraph' : 'heading',
      attrs: index === 4
        ? { academicRole, firstLineIndent: 2, lineHeight: '1.5', textAlign: 'justify' }
        : { academicRole, level: index || 1, textAlign: index ? null : 'center' },
      content: [{ type: 'text', text: '论文ABC' }],
    }))
    editor.commands.setContent({ type: 'doc', content })
    const snapshot = editor.getJSON()
    editor.commands.clearContent()
    editor.commands.setContent(snapshot)
    return Array.from(el.children, node => {
      const css = getComputedStyle(node)
      return {
        size: Math.round(parseFloat(css.fontSize) * 0.75),
        font: css.fontFamily,
        indent: css.textIndent,
        align: css.textAlign,
        line: css.lineHeight,
        spacing: [css.paddingTop, css.paddingBottom],
      }
    })
  })
  assert.deepEqual(styles.map(style => style.size), [22, 16, 14, 12, 12])
  assert.deepEqual(styles.map(style => style.spacing), [
    ['0px', '16px'], ['16px', '8px'], ['12px', '8px'], ['8px', '4px'], ['0px', '8px'],
  ])
  assert.equal(styles[0].align, 'center')
  for (const heading of styles.slice(0, 4)) {
    assert.equal(heading.indent, '0px')
    assert.match(heading.font, /SimHei/)
  }
  assert.equal(styles[4].indent, '32px')
  assert.equal(styles[4].line, '24px')
  assert.equal(styles[4].align, 'justify')
  assert.match(styles[4].font, /Times New Roman.*SimSun/)
  for (const [from, to, family, size] of [
    [1, 3, '黑体', '二号'], [8, 10, '黑体', '三号'],
    [29, 31, '宋体', '小四'], [31, 34, 'Times New Roman', '小四'],
  ]) {
    await doc.evaluate((el, range) => el.editor.commands.setTextSelection(range), { from, to })
    for (const [title, expected] of [['字体', family], ['字号', size]]) {
      assert.equal(await page.locator('.picker-trigger[title="' + title + '"]:visible').innerText(), expected)
    }
  }
  const pill = page.locator('.selection-pill:visible')
  await pill.waitFor()
  assert.deepEqual(await pill.locator('button').allInnerTexts(), ['AI 修改', '扩写', '润色', '精简', '纠错', '更多 ›'])
  assert.doesNotMatch(await pill.innerText(), /字体|字号/)
  await pill.getByText('更多 ›').click()
  assert.deepEqual(await pill.locator('button').allInnerTexts(), ['‹ 返回', '学术化改写', '续写', '翻译'])
  await pill.getByText('翻译').click()
  const card = page.locator('.selection-card:visible')
  await card.getByText('翻译选中内容').waitFor()
  await card.locator('textarea').fill('英语')
  assert.match(await card.locator('.card-quote').innerText(), /ABC/)
  await page.keyboard.press('Escape')
  await pill.getByText('AI 修改').click()
  await card.getByText('AI 修改选中内容').waitFor()
  await page.keyboard.press('Escape')
  await pill.getByText('润色').click()
  await page.getByText('AI 修改需要在桌面端使用').waitFor()
  assert.equal(await doc.locator('p').innerText(), '论文ABC')
  await doc.evaluate(el => el.editor.chain().focus('end').splitBlock().insertContent('新增正文').run())
  const next = doc.locator('p').last()
  assert.equal(await next.getAttribute('data-academic-role'), 'body')
  assert.equal(await next.evaluate(el => getComputedStyle(el).textIndent), '32px')
  await doc.evaluate(el => {
    const rows = [['模块', '职责'], ['网关', '路由']]
    el.editor.commands.insertContentAt(el.editor.state.doc.content.size, {
      type: 'table',
      content: rows.map((row, index) => ({
        type: 'tableRow',
        content: row.map(text => ({
          type: index ? 'tableCell' : 'tableHeader',
          content: [{
            type: 'paragraph',
            attrs: { academicRole: 'table', lineHeight: '1.5', textAlign: index ? 'left' : 'center' },
            content: [{ type: 'text', text, marks: index ? [] : [{ type: 'bold' }] }],
          }],
        })),
      })),
    })
  })
  assert.deepEqual(await doc.locator('th').allInnerTexts(), ['模块', '职责'])
  assert.deepEqual(await doc.locator('td').allInnerTexts(), ['网关', '路由'])
  await doc.locator('td').last().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText('转发')
  await page.getByText('布局', { exact: true }).first().click()
  await page.getByTitle('自定义页边距与纸张').click()
  const dialog = page.getByRole('dialog', { name: '页面设置' })
  for (const [index, cm] of ['2', '2.5', '3', '3.5'].entries()) {
    await dialog.getByRole('spinbutton').nth(index).fill(cm)
  }
  await dialog.getByText('确定', { exact: true }).click()
  const margins = await page.locator('.page-sheet:visible').evaluate(sheet => {
    const style = getComputedStyle(sheet)
    return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(parseFloat)
  })
  for (const [index, cm] of [2, 2.5, 3, 3.5].entries()) {
    assert(Math.abs(margins[index] - cm * 96 / 2.54) < 0.1)
  }
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '文件', exact: true }).click()
  await page.getByText('导出 Word', { exact: true }).click()
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()))
  const xml = await zip.file('word/document.xml').async('string')
  const pageMargins = xml.match(/<w:pgMar [^>]*>/)?.[0] ?? ''
  for (const [index, side] of ['top', 'right', 'bottom', 'left'].entries()) {
    assert(pageMargins.includes(`w:${side}="${Math.round(margins[index] * 15)}"`))
  }
  assert.match(xml, /w:before="240"/)
  assert.match(xml, /w:after="120"/)
  assert.match(xml, /w:firstLineChars="200"/)
  assert.match(xml, /新增正文/)
  const table = xml.match(/<w:tbl>.*?<\/w:tbl>/s)?.[0] ?? ''
  assert.equal(table.match(/<w:tr>/g)?.length, 2)
  assert.equal(table.match(/<w:tc>/g)?.length, 4)
  assert.match(table, /路由转发/)
  assert.match(table, /w:sz w:val="21"/)
  assert.doesNotMatch(table, /firstLineChars/)
} finally {
  await browser.close()
}
