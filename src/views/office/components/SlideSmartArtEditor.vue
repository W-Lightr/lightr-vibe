<script setup lang="ts">
// SmartArt 编辑：类型 + 节点列表（每行一个节点，Tab 后是说明）。
import { ref } from 'vue'
import type { SlideSmartArtElement, SlideSmartArtKind } from '../../../types/office'

const props = defineProps<{ element: SlideSmartArtElement }>()
const emit = defineEmits<{
  save: [payload: { kind: SlideSmartArtKind; nodes: SlideSmartArtElement['nodes'] }]
  cancel: []
}>()

const kind = ref<SlideSmartArtKind>(props.element.kind)
const text = ref(
  props.element.nodes
    .map((node) => (node.desc ? `${node.title}\t${node.desc}` : node.title))
    .join('\n'),
)

const kinds: { value: SlideSmartArtKind; label: string }[] = [
  { value: 'process', label: '流程' },
  { value: 'cycle', label: '循环' },
  { value: 'hierarchy', label: '层级' },
  { value: 'list', label: '列表' },
]

function parse(): SlideSmartArtElement['nodes'] {
  const lines = text.value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6)
  const nodes = lines.map((line) => {
    const [title, ...rest] = line.split('\t')
    const desc = rest.join('\t').trim()
    return desc ? { title: title.trim(), desc } : { title: title.trim() }
  })
  if (nodes.length < 2) {
    nodes.push({ title: '节点 2' })
  }
  return nodes
}

function save(): void {
  emit('save', { kind: kind.value, nodes: parse() })
}
</script>

<template>
  <div class="sa-modal" @click.self="emit('cancel')">
    <div class="sa-card">
      <div class="sa-head">
        <span class="sa-title">编辑 SmartArt</span>
        <span class="sa-hint">每行一个节点；Tab 后写说明，最多 6 个节点</span>
      </div>

      <div class="sa-kinds">
        <button
          v-for="option in kinds"
          :key="option.value"
          class="sa-kind"
          :class="{ active: kind === option.value }"
          @click="kind = option.value"
        >
          {{ option.label }}
        </button>
      </div>

      <textarea v-model="text" class="sa-text" spellcheck="false" />

      <div class="sa-actions">
        <button class="sa-cancel" @click="emit('cancel')">取消</button>
        <button class="sa-save" @click="save">保存</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sa-modal {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 32%);
}

.sa-card {
  width: 520px;
  max-width: calc(100vw - 48px);
  border: 1px solid #e3e6ea;
  border-radius: 12px;
  background: #fff;
  padding: 14px;
  box-shadow: 0 18px 48px rgb(0 0 0 / 18%);
}

.sa-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-bottom: 8px;
}

.sa-title {
  font-size: 13px;
  font-weight: 600;
  color: #232528;
}

.sa-hint {
  font-size: 11px;
  color: #8a8f99;
}

.sa-kinds {
  display: flex;
  gap: 4px;
  margin-bottom: 8px;
}

.sa-kind {
  height: 26px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 0 12px;
  font-size: 11.5px;
  color: #4b5057;
  cursor: pointer;
}

.sa-kind.active {
  border-color: #185abd;
  background: #eef4fd;
  color: #185abd;
}

.sa-text {
  width: 100%;
  min-height: 160px;
  resize: vertical;
  border: 1px solid #e3e6ea;
  border-radius: 8px;
  padding: 8px 10px;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  color: #232528;
  outline: none;
}

.sa-text:focus {
  border-color: #185abd;
  box-shadow: 0 0 0 2px rgb(24 90 189 / 12%);
}

.sa-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 12px;
}

.sa-cancel,
.sa-save {
  height: 30px;
  border-radius: 6px;
  padding: 0 14px;
  font-size: 12px;
  cursor: pointer;
}

.sa-cancel {
  border: 1px solid #e3e6ea;
  background: #fff;
  color: #4b5057;
}

.sa-save {
  border: none;
  background: #185abd;
  color: #fff;
  font-weight: 500;
}

.sa-save:hover {
  background: #124a9e;
}
</style>
