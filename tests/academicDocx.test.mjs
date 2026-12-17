import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import { buildDocxBlob, DEFAULT_PAGE_SETUP } from '../src/services/officeDocx.ts'

async function paragraphs(content) {
  const blob = await buildDocxBlob({ title: '文件名', content: { type: 'doc', content } })
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const xml = await zip.file('word/document.xml').async('string')
  return xml.match(/<w:p>.*?<\/w:p>/gs)
}

const text = { type: 'text', text: '论文 ABC 123' }
const body = {
  type: 'paragraph',
  attrs: { academicRole: 'body', firstLineIndent: 2, textAlign: 'justify', lineHeight: '1.5' },
  content: [text],
}

test('academic DOCX preserves title, heading sizes, script fonts and paragraph style', async () => {
  const rows = await paragraphs([
    { type: 'heading', attrs: { academicRole: 'title', textAlign: 'center' }, content: [text] },
    ...[1, 2, 3].map(level => ({ type: 'heading', attrs: { level, academicRole: 'h' + level }, content: [text] })),
    body,
  ])
  assert.equal(rows.length, 5)
  for (const [index, [before, after]] of [[0, 240], [240, 120], [180, 120], [120, 60], [0, 120]].entries()) {
    const row = rows[index]
    assert.match(row, /w:color w:val="000000"/)
    assert.match(row, /w:line="360"/)
    assert.ok(row.includes(`w:before="${before}"`))
    assert.ok(row.includes(`w:after="${after}"`))
    if (index < 4) {
      assert.match(row, /<w:keepNext\/>/)
      assert.match(row, /<w:b\/>/)
    }
  }
  assert.match(rows[0], /w:jc w:val="center"/)
  for (const [i, size] of [44, 32, 28, 24].entries()) {
    assert.match(rows[i], /w:eastAsia="SimHei"/)
    assert.ok(rows[i].includes('w:sz w:val="' + size + '"'))
    assert.doesNotMatch(rows[i], /firstLine/)
  }
  assert.match(rows[4], /w:eastAsia="SimSun"/)
  assert.match(rows[4], /w:ascii="Times New Roman"/)
  assert.match(rows[4], /w:hAnsi="Times New Roman"/)
  assert.match(rows[4], /w:sz w:val="24"/)
  assert.match(rows[4], /w:firstLineChars="200"/)
  assert.match(rows[4], /w:jc w:val="both"/)
  assert.match(rows[4], /w:line="360"/)
  assert.match(rows[4], /w:lineRule="auto"/)
})

test('DOCX uses independent margins and preserves the actual landscape page dimensions', async () => {
  const setup = {
    ...DEFAULT_PAGE_SETUP, orientation: 'landscape', widthTwips: 16838, heightTwips: 11906,
    marginTop: 1200, marginRight: 1440, marginBottom: 900, marginLeft: 1800,
  }
  const blob = await buildDocxBlob({ title: '文档', content: { type: 'doc', content: [body] } }, setup)
  const zip = await JSZip.loadAsync(await blob.arrayBuffer())
  const xml = await zip.file('word/document.xml').async('string')
  assert.match(xml, /w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/)
  assert.match(xml, /w:pgMar w:top="1200" w:right="1440" w:bottom="900" w:left="1800"/)
})

test('DOCX keeps overrides and excludes lists, tables and legacy text from academic indentation', async () => {
  const override = { ...text, marks: [{ type: 'textStyle', attrs: { fontFamily: 'Arial', fontSize: '20px' } }] }
  const rows = await paragraphs([
    { ...body, content: [override] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [body] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [body] }] }] },
    { type: 'paragraph', content: [text] },
  ])
  assert.match(rows[0], /文件名/)
  assert.match(rows[0], /w:sz w:val="44"/)
  assert.match(rows[1], /w:ascii="Arial"/)
  assert.match(rows[1], /w:sz w:val="30"/)
  assert.equal(rows.length, 5)
  assert.doesNotMatch(rows.slice(2).join(''), /firstLine/)
  assert.doesNotMatch(rows[4], /SimSun|Times New Roman/)
})
