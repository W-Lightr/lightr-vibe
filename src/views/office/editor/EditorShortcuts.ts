// 编辑器通用键位：Tab 缩进、Shift+Tab 反缩进、Ctrl/Cmd+Enter 分页。
// why: Tiptap 没有段落 Tab 缩进；列表缩进与表格单元格跳转各有自己的命令，
// 这里按上下文分派，避免抢占表格自身的 Tab 行为。
import { Extension } from '@tiptap/core'

export const EditorShortcuts = Extension.create({
  name: 'editorShortcuts',

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        const { editor } = this
        // 表格依赖 prosemirror-tables 的 Tab 跳格；返回 false 让它继续处理
        if (editor.isActive('table')) return false
        // 代码块里 Tab 应该插入缩进字符，而不是缩进整段
        if (editor.isActive('codeBlock')) {
          editor.commands.insertContent('  ')
          return true
        }
        // 列表里 Tab 缩进层级；已在最深层时也吞掉按键，避免焦点跳出编辑器
        if (editor.isActive('listItem')) {
          editor.commands.sinkListItem('listItem')
          return true
        }
        editor.commands.indent()
        return true
      },

      'Shift-Tab': () => {
        const { editor } = this
        if (editor.isActive('table')) return false
        if (editor.isActive('codeBlock')) return true
        if (editor.isActive('listItem')) {
          editor.commands.liftListItem('listItem')
          return true
        }
        editor.commands.outdent()
        return true
      },

      'Mod-Enter': () => this.editor.commands.setPageBreak(),
    }
  },
})
