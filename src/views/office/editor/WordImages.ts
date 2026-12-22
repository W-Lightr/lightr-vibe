import Image from '@tiptap/extension-image'
import { NodeSelection, Plugin } from '@tiptap/pm/state'
import type { JSONContent } from '@tiptap/core'
import type { OoxmlFormatOp } from '../../../services/officeOoxml'
import type { OfficeDocDraft } from '../../../types/office'

const options = {
  allowBase64: true,
  resize: { enabled: true, minWidth: 16, minHeight: 16, alwaysPreserveAspectRatio: true },
}

const EditableImage = Image.extend({
  addNodeView() {
    const create = this.parent?.()
    if (!create) return null
    return props => {
      const view = create(props)
      const update = view.update?.bind(view)
      const image = (view.dom as HTMLElement).querySelector('img')
      // The resize view handles pointer drags itself. Synchronize undo and replacements too.
      view.update = (node, decorations, inner) => {
        if (!update?.(node, decorations, inner)) return false
        if (image) {
          image.style.width = node.attrs.width ? `${node.attrs.width}px` : ''
          image.style.height = node.attrs.height ? `${node.attrs.height}px` : ''
        }
        return true
      }
      return view
    }
  },
})

// Keep the existing block node for inserted images and Agent operations.
export const BlockImage = EditableImage.extend({
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, before, after) {
        const selection = before.selection
        if (!(selection instanceof NodeSelection) || !after.selection.empty ||
            !['inlineImage', 'image'].includes(selection.node.type.name) ||
            before.doc.content.size !== after.doc.content.size ||
            !transactions.some(tr => tr.docChanged)) return null
        const updated = after.doc.nodeAt(selection.from)
        if (!updated || updated.type !== selection.node.type || updated.eq(selection.node)) return null
        // setNodeMarkup maps an inline selection to a caret. Keep the handles available.
        return after.tr.setSelection(NodeSelection.create(after.doc, selection.from))
      },
    })]
  },
}).configure(options)
export const InlineImage = EditableImage.extend({
  name: 'inlineImage',
  addCommands: () => ({}),
  addInputRules: () => [],
  parseHTML: () => [{ tag: 'img[data-inline-image]' }],
  addAttributes() {
    return {
      ...this.parent?.(),
      sourcePart: { default: null, rendered: false },
      replaced: { default: false, rendered: false },
    }
  },
}).configure({ ...options, inline: true, HTMLAttributes: { 'data-inline-image': '' } })

// Older drafts placed a block image inside a paragraph, which violates the schema.
export function normalizeImages(doc: JSONContent): JSONContent {
  if (!doc.content) return doc
  const inline = doc.type === 'paragraph' || doc.type === 'heading'
  return { ...doc, content: doc.content.map(child =>
    inline && child.type === 'image' ? { ...child, type: 'inlineImage' } : normalizeImages(child),
  ) }
}

function pictures(doc: JSONContent) {
  const result: JSONContent[] = []
  function visit(node: JSONContent) {
    if (node.type === 'image' || node.type === 'inlineImage') result.push(node)
    node.content?.forEach(visit)
  }
  visit(doc)
  return result
}

type Baseline = NonNullable<OfficeDocDraft['imageBaseline']>

export function imageBaseline(doc: JSONContent): Baseline {
  return pictures(doc).map(({ attrs }) => ({
    part: attrs?.sourcePart ?? '', width: Number(attrs?.width) || 0, height: Number(attrs?.height) || 0,
  }))
}

// Image patches target a media part, which can be shared by multiple drawings.
export function imagePatches(doc: JSONContent, original: Baseline): OoxmlFormatOp[] | null {
  const ops: OoxmlFormatOp[] = []
  const current = pictures(doc)
  if (current.some(node => !node.attrs?.sourcePart)) return null
  let index = 0
  for (const { part, width, height } of original) {
    if (!part) return null
    const attrs = current[index]?.attrs
    const shared = original.filter(item => item.part === part).length > 1
    if (attrs?.sourcePart !== part) {
      if (shared) return null
      ops.push({ op: 'delete_image', part })
      continue
    }
    index++
    if (attrs.replaced) {
      const ext = part.split('.').pop()?.toLowerCase().replace('jpg', 'jpeg')
      const [prefix, dataBase64] = String(attrs.src).split(',')
      if (shared || !dataBase64 || prefix !== `data:image/${ext};base64`) return null
      ops.push({ op: 'replace_image', part, dataBase64 })
    }
    if (Number(attrs.width) !== width || Number(attrs.height) !== height) {
      if (shared || !attrs.width || !attrs.height) return null
      ops.push({
        op: 'set_image_size', part,
        widthEmu: Math.round(attrs.width * 9525), heightEmu: Math.round(attrs.height * 9525),
      })
    }
  }
  return index === current.length ? ops : null
}
