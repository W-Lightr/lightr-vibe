import { test } from 'node:test'
import assert from 'node:assert/strict'
import { qcSlidePages } from '../src/views/office/components/slideQc.ts'

function slide() {
  return {
    id: 'cover', title: '封面', background: '#ffffff',
    elements: [{ id: 'a', x: 40, y: 60, width: 180, text: '标题', fontSize: 20, fill: '#ffffff' }],
  }
}

test('corrects invisible text on a solid fill while respecting foreground assets', () => {
  const page = slide()
  page.shapes = [{ id: 'b', x: 0, y: 0, width: 960, height: 540, kind: 'rect', fill: '#222222' }]
  assert.equal(qcSlidePages([page]).fixes, 0)
  page.shapes[0].fill = '#ffffff'
  assert.equal(qcSlidePages([page]).fixes, 1)
  assert.equal(page.elements[0].fill, '#000000')
  page.shapes[0].fill = '#111111'
  page.images = [{ ...page.shapes[0], id: 'photo', kind: undefined }]
  assert.equal(qcSlidePages([page]).fixes, 0)
})

test('reports data obscured by text and keeps long Chinese text intact', () => {
  const page = slide()
  page.charts = [{ x: 0, y: 50, width: 500, height: 450, id: 'chart', kind: 'line' }]
  const text = '超长的正文内容'.repeat(200)
  page.elements[0].text = text
  const { issues } = qcSlidePages([page])
  assert.ok(issues.some(issue => issue.includes('遮挡')))
  assert.ok(issues.some(issue => issue.includes('溢出')))
  assert.equal(page.elements[0].text, text)
})
