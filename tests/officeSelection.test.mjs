import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Schema } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { history, undo } from '@tiptap/pm/history'
import { applySelectionResult, selectionPrompt } from '../src/views/office/components/selectionEdit.ts'

const schema = new Schema({
  nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} },
  marks: { strong: {} },
})

function fixture() {
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('前', [schema.mark('strong')]), schema.text('甲')]),
    schema.node('paragraph', null, [schema.text('乙后')]),
  ])
  const editor = {
    state: EditorState.create({ doc, plugins: [history()] }),
    view: { dispatch: tr => { editor.state = editor.state.apply(tr) } },
    commands: { undo: () => undo(editor.state, editor.view.dispatch) },
  }
  return { editor, request: { from: 2, to: 6, doc, append: false, instruction: '润色' } }
}

test('only selected runs enter completion, preserved surroundings and undo', () => {
  const { editor, request } = fixture()
  assert.deepEqual(JSON.parse(selectionPrompt(request).prompt), ['甲', '乙'])
  const rollback = applySelectionResult(editor, request, '["改写甲","改写乙"]')
  assert.equal(editor.state.doc.textContent, '前改写甲改写乙后')
  assert.equal(editor.state.doc.firstChild.firstChild.marks[0].type.name, 'strong')
  assert.equal(rollback(), true)
  assert(editor.state.doc.eq(request.doc))
})

test('continuation appends, stale and mismatched results do not change the document', () => {
  const { editor, request } = fixture()
  assert.throws(() => applySelectionResult(editor, request, '["单段"]'))
  applySelectionResult(editor, { ...request, append: true }, '接续')
  assert.throws(() => applySelectionResult(editor, request, '["一","二"]'), /文档已更改/)
  assert.equal(editor.state.doc.textContent, '前甲乙接续后')
})
