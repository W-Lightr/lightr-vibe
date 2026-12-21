<script setup lang="ts">
// 脚注/尾注/批注只读预览侧栏：这些内容不在 Tiptap 文档模型里，
// 这里展示导入时的文本 + 待写入的 docx 补丁，避免 AI 改了却“看不见”。
import { computed } from 'vue'
import { MessageSquareText, StickyNote, X } from 'lucide-vue-next'
import type { OoxmlFormatOp } from '../../../services/officeOoxml'

const props = defineProps<{
  notes: Array<{ kind: string; id: string; index: number; text: string }>
  comments: Array<{ id: string; author: string | null; index: number; text: string }>
  pending: OoxmlFormatOp[]
}>()
const emit = defineEmits<{ close: [] }>()

const noteGroups = computed(() => {
  const groups = new Map<string, { key: string; label: string; text: string }>()
  for (const note of props.notes) {
    const key = `${note.kind}:${note.id}`
    const label = `${note.kind === 'endnote' ? '尾注' : '脚注'} ${note.id}`
    const existing = groups.get(key)
    if (existing) existing.text += `\n${note.text}`
    else groups.set(key, { key, label, text: note.text })
  }
  return [...groups.values()]
})

const commentGroups = computed(() => {
  const groups = new Map<string, { key: string; label: string; text: string }>()
  for (const comment of props.comments) {
    const key = `comment:${comment.id}`
    const label = `批注 ${comment.id}${comment.author ? ` · ${comment.author}` : ''}`
    const existing = groups.get(key)
    if (existing) existing.text += `\n${comment.text}`
    else groups.set(key, { key, label, text: comment.text })
  }
  return [...groups.values()]
})

function pendingLabel(op: OoxmlFormatOp): string {
  if (op.op === 'set_part_text') return `${(op.part ?? 'part').replace('word/', '')} 第 ${(op.index ?? 0) + 1} 段`
  if (op.op === 'set_note_text') {
    const kind = op.noteKind === 'comment' ? '批注' : op.noteKind === 'endnote' ? '尾注' : '脚注'
    return `${kind} ${op.noteId ?? ''} 第 ${(op.index ?? 0) + 1} 段`
  }
  if (op.op === 'accept_revisions') return '接受全部修订'
  if (op.op === 'reject_revisions') return '拒绝全部修订'
  if (op.op === 'set_cell_shading') return '单元格底纹'
  return op.op
}
</script>

<template>
  <aside class="notes-panel">
    <div class="notes-head">
      <MessageSquareText class="h-4 w-4 text-neutral-500" />
      <span class="text-[13px] font-semibold text-neutral-800">注释与批注</span>
      <span class="ml-auto text-micro text-neutral-400">只读</span>
      <button class="notes-close" title="关闭" @click="emit('close')">
        <X class="h-3.5 w-3.5" />
      </button>
    </div>

    <div class="notes-body">
      <section v-if="noteGroups.length">
        <p class="notes-title">脚注 / 尾注（{{ noteGroups.length }}）</p>
        <ul class="notes-list">
          <li v-for="item in noteGroups" :key="item.key" class="notes-item">
            <span class="notes-label">
              <StickyNote class="h-3 w-3" />{{ item.label }}
            </span>
            <p class="notes-text">{{ item.text || '（空）' }}</p>
          </li>
        </ul>
      </section>

      <section v-if="commentGroups.length">
        <p class="notes-title">批注（{{ commentGroups.length }}）</p>
        <ul class="notes-list">
          <li v-for="item in commentGroups" :key="item.key" class="notes-item">
            <span class="notes-label">
              <MessageSquareText class="h-3 w-3" />{{ item.label }}
            </span>
            <p class="notes-text">{{ item.text || '（空）' }}</p>
          </li>
        </ul>
      </section>

      <section v-if="pending.length">
        <p class="notes-title">待写入源文件（{{ pending.length }}）</p>
        <ul class="notes-list">
          <li v-for="(op, index) in pending" :key="`${op.op}-${index}`" class="notes-item">
            <span class="notes-label">{{ pendingLabel(op) }}</span>
          </li>
        </ul>
        <p class="notes-hint">导出「保真副本」时统一写入 docx。</p>
      </section>

      <p v-if="!noteGroups.length && !commentGroups.length && !pending.length" class="notes-empty">
        该文档没有脚注、尾注或批注。
      </p>
    </div>
  </aside>
</template>

<style scoped>
.notes-panel {
  display: flex;
  width: 280px;
  flex-shrink: 0;
  flex-direction: column;
  border-left: 1px solid var(--color-line);
  background: var(--color-surface-raised);
}

.notes-head {
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid var(--color-line);
  padding: 10px 12px;
}

.notes-close {
  display: flex;
  height: 22px;
  width: 22px;
  cursor: pointer;
  align-items: center;
  justify-content: center;
  border-radius: 5px;
  color: var(--color-neutral-400);
}

.notes-close:hover {
  background: var(--color-surface-hover);
  color: var(--color-neutral-700);
}

.notes-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 14px;
  overflow-y: auto;
  padding: 12px;
}

.notes-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 600;
  color: var(--color-neutral-500);
}

.notes-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.notes-item {
  border: 1px solid var(--color-line);
  border-radius: 8px;
  background: var(--color-surface-panel);
  padding: 7px 9px;
}

.notes-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  color: var(--color-neutral-600);
}

.notes-text {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--color-neutral-700);
  white-space: pre-wrap;
  word-break: break-word;
}

.notes-hint {
  margin: 6px 0 0;
  font-size: 10.5px;
  color: var(--color-neutral-400);
}

.notes-empty {
  margin: 8px 0;
  font-size: 12px;
  color: var(--color-neutral-400);
}
</style>
