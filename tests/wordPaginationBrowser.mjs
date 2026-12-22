// Run against pnpm dev with node tests/wordPaginationBrowser.mjs [port].
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import JSZip from 'jszip'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  page.on('pageerror', console.error)
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office', { timeout: 90000 })
  await page.locator('.office-home, [data-drag-region]').first().waitFor()
  await page.keyboard.press('Control+n')
  const doc = page.locator('.doc-editor:visible')
  await doc.waitFor()
  const zip = new JSZip()
  const body = (text, props = '') => `<w:p><w:pPr>${props}<w:spacing w:line="480" w:lineRule="auto"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
  const manual = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
  const entry = (n) => `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="7800"/></w:tabs></w:pPr>
    <w:hyperlink w:anchor="_Toc${n}"><w:r><w:t>项目${n}</w:t><w:tab/><w:t>${n + 3}</w:t></w:r></w:hyperlink></w:p>`
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    ${body('').repeat(3)}${body('系统名称')}${body('实施方案')}${body('').repeat(10)}${body('公司')}${body('日期')}
    ${manual}${body('目录', '<w:pageBreakBefore/>')}${Array.from({ length: 17 }, (_, n) => entry(n)).join('')}
    ${manual}${body('产品描述', '<w:pageBreakBefore/><w:keepNext/>')}${body('正文'.repeat(95))}${body('设备清单')}
  </w:body></w:document>`)
  const layout = await doc.evaluate(async (el, bytes) => {
    const { importDocx } = await import('/src/services/officeDocxImport.ts')
    const { content } = await importDocx(new Blob([Uint8Array.from(bytes)]))
    el.editor.commands.setContent(content)
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame)
    const cards = [...document.querySelectorAll('.page-card')].map(card => card.getBoundingClientRect())
    return [...el.querySelectorAll('p')].filter(p => p.textContent).map(p => {
      const rect = p.getBoundingClientRect()
      return 1 + cards.findIndex(card => rect.top >= card.top && rect.bottom <= card.bottom)
    })
  }, Array.from(await zip.generateAsync({ type: 'uint8array' })))
  assert.deepEqual(layout, [...Array(4).fill(1), ...Array(18).fill(2), 3, 3, 3])
  const wheel = await doc.evaluate(async el => {
    const sheet = el.closest('.page-sheet')
    const canvas = sheet.parentElement.parentElement
    const slider = document.querySelector('input[aria-label="缩放比例"]')
    canvas.scrollTop = 1100
    const { top, left } = canvas.getBoundingClientRect()
    const clientY = top + 100
    const clientX = left + canvas.clientWidth / 2
    const anchor = () => (clientY - sheet.getBoundingClientRect().top) * 100 / Number(slider.value)
    const roll = async (deltaY, ctrlKey = true) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, ctrlKey, clientX, clientY })
      el.dispatchEvent(event)
      await Promise.resolve()
      return [event.defaultPrevented, Number(slider.value)]
    }
    const ordinary = await roll(100, false)
    const before = anchor()
    const up = await roll(-100)
    const drift = Math.abs(anchor() - before)
    const down = await roll(100)
    for (let i = 0; i < 11; i++) await roll(-100)
    const max = await roll(-100)
    for (let i = 0; i < 16; i++) await roll(100)
    const min = await roll(100)
    for (let i = 0; i < 5; i++) await roll(-100)
    return { ordinary, up, down, drift, max, min }
  })
  assert.ok(wheel.drift < 2, JSON.stringify(wheel))
  assert.deepEqual([wheel.ordinary, wheel.up, wheel.down, wheel.max, wheel.min],
    [[false, 100], [true, 110], [true, 100], [true, 200], [true, 50]])
  const leaders = await doc.locator('.dot-tab').evaluateAll(tabs => tabs.map(tab => tab.getBoundingClientRect().width))
  assert.equal(leaders.length, 17)
  assert.ok(leaders.every(width => width > 300), JSON.stringify(leaders))
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:r><w:t>封面</w:t><w:br w:type="page"/></w:r></w:p>
    ${body('目录')}<w:p><w:r><w:br w:type="page"/><w:t>正文</w:t><w:br w:type="page"/><w:t>续页</w:t></w:r></w:p>
    ${body('末段')}</w:body></w:document>`)
  const mixed = await doc.evaluate(async (el, bytes) => {
    const { importDocx } = await import('/src/services/officeDocxImport.ts')
    const { content } = await importDocx(new Blob([Uint8Array.from(bytes)]))
    const { annotateContentWithOoxml } = await import('/src/services/officeOoxmlImport.ts')
    annotateContentWithOoxml(content, {
      blocks: [0, 1, 2, 3].map(index => ({ kind: 'paragraph', index })),
      preservedParts: [],
    })
    el.editor.commands.setContent(content)
    el.editor.state.doc.check()
    return content.content.map(item => [item.content?.[0]?.text ?? item.type, item.attrs?.ooxmlBlockIndex ?? null])
  }, Array.from(await zip.generateAsync({ type: 'uint8array' })))
  assert.deepEqual(mixed, [['封面', 0], ['pageBreak', null], ['目录', 1], ['pageBreak', null],
    ['正文', null], ['pageBreak', null], ['续页', null], ['末段', 3]])
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:body><w:p><w:r><w:t>目录</w:t></w:r></w:p>
    <w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>正文</w:t></w:r></w:p>
    <w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="6000"/></w:tblGrid>
    <w:tr><w:tc><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr>
    </w:tbl></w:body></w:document>`)
  const widths = await doc.evaluate(async (el, bytes) => {
    const { importDocx } = await import('/src/services/officeDocxImport.ts')
    const { content } = await importDocx(new Blob([Uint8Array.from(bytes)]))
    el.editor.commands.setContent(content)
    return content.content[2].content[0].content.map(cell => cell.attrs.colwidth)
  }, Array.from(await zip.generateAsync({ type: 'uint8array' })))
  assert.deepEqual(widths, [[100], [400]])
  await page.waitForFunction(() => document.querySelectorAll('.page-card').length === 2)
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  zip.file('word/styles.xml', `<w:styles ${ns}><w:style w:styleId="2"><w:pPr>
    <w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style></w:styles>`)
  zip.file('word/numbering.xml', `<w:numbering ${ns}>
    <w:abstractNum w:abstractNumId="8"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/>
    <w:pStyle w:val="2"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="8"/></w:num></w:numbering>`)
  zip.file('word/document.xml', `<w:document ${ns}><w:body>
    ${body('第一节', '<w:pStyle w:val="2"/>')}${body('第二节', '<w:pStyle w:val="2"/>')}
    <w:p><w:pPr><w:spacing w:line="560" w:lineRule="exact"/></w:pPr><w:r><w:t>正文</w:t></w:r></w:p>
    <w:sectPr><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>
  </w:body></w:document>`)
  const grid = await doc.evaluate(async (el, bytes) => {
    const { importDocx } = await import('/src/services/officeDocxImport.ts')
    const { content } = await importDocx(new Blob([Uint8Array.from(bytes)]))
    el.editor.commands.setContent(content)
    return [...el.querySelectorAll('p')].map(p => [p.dataset.numberLabel ?? '', parseFloat(getComputedStyle(p).lineHeight)])
  }, Array.from(await zip.generateAsync({ type: 'uint8array' })))
  assert.deepEqual(grid.map(([label]) => label), ['1.', '2.', ''])
  assert.ok(Math.abs(grid[0][1] / 20.8 - Math.round(grid[0][1] / 20.8)) < 0.001)
  assert.equal(grid[2][1], 37.33)
  // Editing far down the document must not collapse preceding sheets for one frame.
  await doc.evaluate(el => {
    const paragraph = { type: 'paragraph', content: [{ type: 'text', text: '测试正文段落' }] }
    el.editor.commands.setContent({ type: 'doc', content: Array.from({ length: 10 }, (_, i) =>
      [...(i ? [{ type: 'pageBreak' }] : []), ...Array(12).fill(paragraph)]).flat() })
  })
  await page.waitForFunction(() => document.querySelectorAll('.page-card').length === 10)
  await doc.evaluate(async el => {
    const p = el.querySelectorAll('p')[100]
    el.editor.commands.setTextSelection(el.editor.view.posAtDOM(p.firstChild, 3))
    el.editor.view.focus()
    p.scrollIntoView({ block: 'center' })
    await new Promise(requestAnimationFrame)
  })
  const position = () => doc.evaluate(el => {
    const canvas = el.closest('.page-sheet').parentElement.parentElement
    const caret = el.editor.view.coordsAtPos(el.editor.state.selection.head)
    return { scroll: canvas.scrollTop, y: caret.top, pages: document.querySelectorAll('.page-card').length }
  })
  const before = await position()
  await page.keyboard.press('Enter')
  await doc.evaluate(async () => {
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
  })
  const after = await position()
  assert.equal(after.pages, 10)
  assert.ok(Math.abs(after.scroll - before.scroll) < 2, JSON.stringify({ before, after }))
  assert.ok(after.y > before.y && after.y - before.y < 60, JSON.stringify({ before, after }))
  for (const count of [80, 1]) {
    const original = await doc.evaluate((el, count) => {
      const cell = (n) => '<td><p>' + '分页测试'.repeat(n) + '</p></td>'
      const row = '<tr>' + cell(count === 1 ? 900 : 2) + cell(count === 1 ? 650 : 1) + '</tr>'
      el.editor.commands.setContent('<p>目录</p><div data-page-break></div><table><tbody>'
        + row.repeat(count) + '</tbody></table><p>部署方式</p>')
      return el.editor.getJSON()
    }, count)
    await page.waitForFunction(() => document.querySelectorAll('.page-card').length >= 3)
    let pages
    for (const zoom of [1, 0.8, 1.25]) {
      const result = await doc.evaluate(async (el, zoom) => {
        const sheet = el.closest('.page-sheet')
        sheet.parentElement.style.zoom = zoom
        el.editor.commands.setTextSelection(1)
        for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame)
        const cards = Array.from(sheet.querySelectorAll('.page-card'), (card) => card.getBoundingClientRect())
        const outside = []
        for (const p of el.querySelectorAll('p')) {
          const range = document.createRange()
          range.selectNodeContents(p)
          for (const rect of range.getClientRects()) {
            if (rect.width && rect.height < 50 && !cards.some((card) =>
              rect.top >= card.top && rect.bottom <= card.bottom)) outside.push(rect.top)
          }
        }
        return { outside, pages: cards.length, json: el.editor.getJSON(),
          mask: getComputedStyle(el.querySelector('.tableWrapper')).maskImage,
          tableTop: el.querySelector('tr').getBoundingClientRect().top,
          second: cards[1]?.top }
      }, zoom)
      console.log(count, zoom, result.pages, result.outside.length)
      pages ??= result.pages
      assert.equal(result.pages, pages)
      if (count === 1) assert.match(result.mask, /linear-gradient/)
      assert.ok(result.pages >= 3 && result.tableTop >= result.second)
      assert.deepEqual(result.outside, [])
      assert.deepEqual(result.json, original)
    }
  }
} finally {
  await browser.close()
}
