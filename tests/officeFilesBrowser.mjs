import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import JSZip from 'jszip'
import pptxgen from 'pptxgenjs'
import XLSX from 'xlsx'
import { buildDocxBlob } from '../src/services/officeDocx.ts'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office', { timeout: 180000 })
  const menu = page.getByRole('button', { name: '文件', exact: true })
  const label = name => page.getByText(name, { exact: true })
  async function openFile(name, buffer, home = false) {
    if (!home) await menu.click()
    const chooser = page.waitForEvent('filechooser')
    await label(home ? '打开本地文件' : '打开本地文件…').click()
    await (await chooser).setFiles({ name, buffer, mimeType: 'application/octet-stream' })
  }
  async function download(format) {
    await menu.waitFor()
    assert.equal(await page.getByRole('button', { name: /导出/ }).count(), 0)
    await menu.click()
    const pending = page.waitForEvent('download')
    await label('导出 ' + format).click()
    return readFile(await (await pending).path())
  }
  const document = await buildDocxBlob({ title: '报告', content: {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '原文保留' }] }],
  } })
  await openFile('报告.DOCX', Buffer.from(await document.arrayBuffer()), true)
  await page.locator('.doc-editor:visible').getByText('原文保留').waitFor()
  const book = XLSX.utils.book_new()
  for (const name of ['进度', '计划']) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[name + '内容']]), name)
  await openFile('汇总.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))
  await label('汇总').first().waitFor()
  const exported = XLSX.read(await download('Excel'))
  assert.deepEqual(exported.SheetNames, ['进度', '计划'])
  for (const name of exported.SheetNames) assert.equal(exported.Sheets[name].A1.v, name + '内容')
  const deck = new pptxgen()
  deck.addSlide().addText('本周计划', { x: 1, y: 1, w: 4, h: 1 })
  await openFile('演示.pptx', await deck.write({ outputType: 'nodebuffer' }))
  await label('演示').first().waitFor()
  const zip = await JSZip.loadAsync(await download('PPT'))
  assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /本周计划/)
  await openFile('损坏.xlsx', Buffer.from('broken'))
  await page.getByText(/打开失败/).first().waitFor()
  await label('报告').first().click()
  await page.locator('.doc-editor:visible').getByText('原文保留').waitFor()
} finally {
  await browser.close()
}
