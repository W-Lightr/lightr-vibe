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
  const history = () => page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.recent.v1') ?? '[]')
    .map(entry => entry.title))
  // Mock only the desktop picker and disk read. Parsing and history use the real services.
  async function mockFile(name, buffer) {
    await page.evaluate(({ path, bytes }) => {
      window.__TAURI_INTERNALS__ = {
        async invoke(command, args) {
          if (command === 'plugin:dialog|open') return path
          if (command === 'fs_read_binary') {
            delete window.__TAURI_INTERNALS__
            if (path !== args.path || !bytes) throw new Error('文件不存在')
            return bytes
          }
          throw new Error(command)
        },
      }
    }, { path: 'D:\\资料\\' + name, bytes: buffer ? Array.from(buffer) : null })
  }
  async function openFile(name, buffer, home = false) {
    if (!home) await menu.click()
    await mockFile(name, buffer)
    await label(home ? '打开本地文件' : '打开本地文件…').click()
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
    type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '原文保留' }] },
      ...Array.from({ length: 120 }, () => ({ type: 'paragraph', content: [{ type: 'text', text: '段落'.repeat(60) }] })),
    ],
  } })
  await label('打开本地文件').waitFor()
  assert.equal(await label('Word 样式工具').count(), 0)
  // Leave room for the index, but not for the document body.
  await page.evaluate(() => localStorage.setItem('existing-data', 'x'.repeat(5 * 1024 * 1024 - 8192)))
  await openFile('报告.DOCX', Buffer.from(await document.arrayBuffer()), true)
  await page.locator('.doc-editor:visible').getByText('原文保留').waitFor()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('lightr.office.recent.v1'))[0]?.kind === 'doc')
  assert.deepEqual(await history(), ['报告'])
  await page.evaluate(() => localStorage.removeItem('existing-data'))
  const book = XLSX.utils.book_new()
  for (const name of ['进度', '计划']) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[name + '内容']]), name)
  await openFile('汇总.xlsx', XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }))
  await label('汇总').first().waitFor()
  await page.locator('[id^="univer-sheet-"]:visible').waitFor()
  assert.deepEqual(await history(), ['汇总', '报告'])
  const exported = XLSX.read(await download('Excel'))
  assert.deepEqual(exported.SheetNames, ['进度', '计划'])
  for (const name of exported.SheetNames) assert.equal(exported.Sheets[name].A1.v, name + '内容')
  const deck = new pptxgen()
  deck.addSlide().addText('本周计划', { x: 1, y: 1, w: 4, h: 1 })
  await openFile('演示.pptx', await deck.write({ outputType: 'nodebuffer' }))
  await label('演示').first().waitFor()
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('lightr.office.recent.v1'))[0]?.kind === 'slide')
  assert.deepEqual(await history(), ['演示', '汇总', '报告'])
  const zip = await JSZip.loadAsync(await download('PPT'))
  assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /本周计划/)
  await openFile('损坏.xlsx', Buffer.from('broken'))
  await page.getByText(/打开失败/).first().waitFor()
  assert.deepEqual(await history(), ['演示', '汇总', '报告'])
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('Draft.v2'))), [])
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.recent.v1'))[2].path), 'D:\\资料\\报告.DOCX')
  await page.reload()
  await label('报告').waitFor()
  await mockFile('报告.DOCX', null)
  await label('报告').click()
  await page.getByText(/无法打开原文件/).first().waitFor()
  const newer = await buildDocxBlob({ title: '报告', content: {
    type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '磁盘新内容' }] }],
  } })
  await mockFile('报告.DOCX', Buffer.from(await newer.arrayBuffer()))
  await label('报告').click()
  await page.locator('.doc-editor:visible').getByText('磁盘新内容').waitFor()
  assert.deepEqual(await history(), ['报告', '演示', '汇总'])
  await page.locator('.doc-editor:visible').click()
  await page.keyboard.insertText('修改')
  await page.getByRole('button', { name: '关闭 报告' }).click()
  await label('不保存').click()
  await label('打开本地文件').waitFor()
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes('Draft.v2'))), [])
  await page.evaluate(async () => {
    for (const name of ['lightr.office.drafts', 'unrelated']) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1)
        request.onupgradeneeded = () => request.result.createObjectStore('documents').put('test', 'removed')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
      })
    }
    localStorage.removeItem('lightr.office.removedDraftDatabase.v1')
    const title = '旧版草稿'
    localStorage.setItem('lightr.office.docDraft.v2.old', JSON.stringify({
      title, version: 3, updatedAt: Date.now(),
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '历史正文' }] }] },
    }))
    localStorage.setItem('lightr.office.recent.v1', JSON.stringify([
      { title: '已废弃', kind: 'doc', id: 'removed', updatedAt: Date.now(), starred: true },
      { title: '原文件', kind: 'doc', id: 'file', path: 'D:/资料/原文件.docx', updatedAt: 1, starred: false },
      { title, kind: 'doc', id: 'old', updatedAt: Date.now(), starred: true },
    ]))
  })
  await page.reload()
  await label('旧版草稿').waitFor()
  await page.waitForFunction(() => localStorage.getItem('lightr.office.removedDraftDatabase.v1') === '1')
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map(db => db.name))
  assert.ok(databases.includes('unrelated'))
  assert.ok(!databases.includes('lightr.office.drafts'))
  assert.deepEqual(await history(), ['旧版草稿', '原文件'])
  await label('旧版草稿').click()
  await page.locator('.doc-editor:visible').getByText('历史正文').waitFor()
  await page.locator('.doc-editor:visible').click()
  await page.keyboard.insertText('新增文字')
  await page.getByRole('button', { name: '关闭 旧版草稿' }).click()
  await label('打开本地文件').waitFor()
  await page.reload()
  await label('旧版草稿').click()
  await page.locator('.doc-editor:visible').getByText(/新增文字/).waitFor()
} finally {
  await browser.close()
}
