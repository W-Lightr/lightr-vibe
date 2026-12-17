import test from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { importSheet, exportSheetData } from '../src/services/officeSheetImport.ts'

for (const format of ['xlsx', 'xls', 'xlsb', 'xlsm', 'ods']) {
  test('import and export multiple worksheets from ' + format, async () => {
    const book = XLSX.utils.book_new()
    const first = XLSX.utils.aoa_to_sheet([['名称', '值'], ['样例', 42]])
    if (format === 'xlsx') first.B2.f = '21*2'
    XLSX.utils.book_append_sheet(book, first, '输入')
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[null, null, '第二页']]), '数据')
    const bytes = XLSX.write(book, { bookType: format, type: 'array' })
    const { workbook } = await importSheet(new Blob([bytes]), format)
    const result = XLSX.read(exportSheetData(workbook), { type: 'array' })
    assert.deepEqual(result.SheetNames, ['输入', '数据'])
    assert.equal(result.Sheets['输入'].B2.v, 42)
    assert.equal(result.Sheets['数据'].C1.v, '第二页')
    if (format === 'xlsx') assert.equal(result.Sheets['输入'].B2.f, '21*2')
  })
}

test('delimited text preserves identifiers and non-ASCII names', async () => {
  for (const [format, separator] of [['tsv', '\t'], ['csv', ',']]) {
    const { workbook } = await importSheet(new Blob(['姓名' + separator + '0012']), format)
    const row = workbook.sheets[workbook.sheetOrder[0]].cellData[0]
    assert.equal(row[0].v, '姓名')
    assert.equal(row[1].v, '0012')
  }
  await assert.rejects(importSheet(new Blob(['invalid']), 'xlsx'))
})
