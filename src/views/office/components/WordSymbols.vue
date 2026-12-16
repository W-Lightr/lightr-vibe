<script setup lang="ts">
// 符号面板：常用 Unicode 字符网格，点击插入到编辑器。
// 不引第三方图标库；分类与 Word「符号」对话框的常见分区一致。
import type { Editor } from '@tiptap/core'

const props = defineProps<{ editor: Editor | null }>()
const emit = defineEmits<{ close: [] }>()

const categories: { label: string; chars: string[] }[] = [
  {
    label: '常用标点',
    chars: ['—', '…', '·', '、', '。', '《', '》', '「', '」', '『', '』', '〈', '〉', '【', '】', '〔', '〕', '〖', '〗'],
  },
  {
    label: '数学',
    chars: ['×', '÷', '±', '∓', '≈', '≠', '≤', '≥', '∞', '∑', '∏', '√', '∫', '∂', '∆', '∇', '∈', '∉', '⊂', '⊃', '⊥', '∥', '∠', '°'],
  },
  {
    label: '货币',
    chars: ['¥', '$', '€', '£', '¢', '₩', '₽', '₹', '℃', '‰', '％', '№'],
  },
  {
    label: '箭头',
    chars: ['←', '→', '↑', '↓', '↔', '↕', '⇄', '⇅', '⇒', '⇐', '⇔', '↗', '↘', '↙', '↖', '➜', '⟶', '⟵'],
  },
  {
    label: '其他',
    chars: ['©', '®', '™', '§', '¶', '†', '‡', '•', '◦', '▪', '▫', '✓', '✗', '★', '☆', '♠', '♥', '♦', '♣', '♪', '♫'],
  },
]

function insert(char: string): void {
  props.editor?.chain().focus().insertContent(char).run()
  emit('close')
}
</script>

<template>
  <div class="symbol-popover" role="dialog" aria-label="插入符号">
    <div class="flex items-center justify-between border-b border-line px-3 py-2">
      <span class="text-body-sm font-semibold text-neutral-900">符号</span>
      <button class="text-caption text-neutral-500 hover:text-neutral-900" @click="emit('close')">✕</button>
    </div>
    <div class="max-h-[320px] overflow-y-auto px-3 py-2">
      <div v-for="category in categories" :key="category.label" class="mb-3">
        <p class="mb-1.5 text-micro font-medium text-neutral-500">{{ category.label }}</p>
        <div class="grid grid-cols-8 gap-0.5">
          <button
            v-for="char in category.chars"
            :key="char"
            class="flex h-7 w-7 items-center justify-center rounded text-[15px] text-neutral-800 transition-colors hover:bg-[#e8f0fe] hover:text-[#185abd]"
            :title="`插入 ${char}`"
            @click="insert(char)"
          >
            {{ char }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.symbol-popover {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 60;
  width: 300px;
  border: 1px solid light-dark(#d9d9d9, var(--color-line-strong));
  border-radius: 6px;
  background: light-dark(#fff, var(--color-surface-raised));
  box-shadow: 0 8px 24px rgb(0 0 0 / 18%);
}
</style>
