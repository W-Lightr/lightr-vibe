<script setup lang="ts">
/**
 * 用户消息气泡。
 *
 * 交互：悬浮时在消息下方（右对齐）显示「复制 / 编辑」快捷操作。
 * - 复制：原始文本写入剪贴板，1.5s 内显示对勾反馈。
 * - 编辑：行内切换为 textarea；发送后由父组件调用 editAndResend
 *   （删除该消息及其后的对话并重新请求模型）。
 * 生成中 `editable=false`：只保留复制，避免与流式输出竞争。
 */
import { computed, nextTick, ref } from 'vue'
import { Check, Copy, Pencil, X } from 'lucide-vue-next'
import type { Message, MessageImage } from '../../../types/session'
import ReferenceCards from './ReferenceCards.vue'
import ImageLightbox from './ImageLightbox.vue'

const props = withDefaults(
  defineProps<{
    message: Message
    /** 生成中禁止编辑（复制仍可用） */
    editable?: boolean
    /** 该消息之后还有多少条消息：>0 时编辑态提示将被截断 */
    laterCount?: number
  }>(),
  { editable: true, laterCount: 0 },
)

const emit = defineEmits<{ 'edit-resend': [content: string] }>()

const isUser = computed(() => props.message.role === 'user')

const copied = ref(false)
const editing = ref(false)
const draft = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)

async function copy() {
  if (!props.message.content.trim()) return
  try {
    await navigator.clipboard.writeText(props.message.content)
    copied.value = true
    setTimeout(() => (copied.value = false), 1500)
  } catch {
    // 剪贴板不可用（无权限 / 非安全上下文）：静默失败，不打断阅读
  }
}

/** 进入编辑态：填入原文、聚焦并把光标放到末尾 */
async function startEdit() {
  if (!props.editable) return
  draft.value = props.message.content
  editing.value = true
  await nextTick()
  const el = textareaRef.value
  if (!el) return
  el.focus()
  el.setSelectionRange(el.value.length, el.value.length)
  grow(el)
}

function cancelEdit() {
  editing.value = false
}

function submitEdit() {
  const content = draft.value.trim()
  if (!content && !props.message.images?.length && !props.message.references?.length) return
  // 不在这里关闭编辑态：父组件成功截断后本组件会卸载；
  // 若发送被门禁拒绝，编辑框保持打开，草稿不丢。
  emit('edit-resend', content)
}

/** textarea 随内容增高，最高 260px 后内部滚动 */
function grow(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 260)}px`
}

function onInput(e: Event) {
  grow(e.target as HTMLTextAreaElement)
}

const actionBtn =
  'flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-surface-hover hover:text-neutral-700'

/** 点缩略图看大图（大图层由 ImageLightbox 负责 Esc / 遮罩关闭） */
const previewImage = ref<MessageImage | null>(null)

/** 单图给更大的预览，多图统一缩略图尺寸（参考：附件在气泡上方，右对齐） */
const thumbClass = computed(() => (props.message.images?.length === 1 ? 'h-36 w-36' : 'h-24 w-24'))
</script>

<template>
  <div v-if="isUser" class="group/msg mb-3 flex flex-col items-end">
    <ReferenceCards :references="message.references" class="mb-1.5 max-w-[75%] justify-end" />
    <!-- 图片附件：气泡上方、右对齐；点开看大图。编辑态也保留，清楚哪些图会一起重发 -->
    <div v-if="message.images?.length" class="mb-1.5 flex max-w-[75%] flex-wrap justify-end gap-1.5">
      <button
        v-for="img in message.images"
        :key="img.id"
        type="button"
        class="cursor-zoom-in overflow-hidden rounded-lg border border-line bg-surface-panel shadow-elev-1 transition-shadow hover:shadow-elev-2"
        :title="img.name"
        @click="previewImage = img"
      >
        <img :src="img.dataUrl" :alt="img.name" :class="[thumbClass, 'block object-cover']" />
      </button>
    </div>

    <!-- 正常气泡（只贴图不打字时不画空气泡） -->
    <div
      v-if="!editing && message.content.trim()"
      class="max-w-[75%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-neutral-100 px-4 py-3 text-body-lg leading-relaxed text-neutral-800 shadow-elev-1"
    >
      {{ message.content }}
    </div>

    <!-- 编辑态：行内输入 + 取消 / 保存并发送 -->
    <div
      v-else
      class="w-full max-w-[75%] rounded-xl border border-line bg-surface-raised p-2 shadow-elev-2 transition-colors focus-within:border-blue-400 focus-within:shadow-[0_0_0_3px_rgba(59,130,246,0.12)]"
    >
      <textarea
        ref="textareaRef"
        v-model="draft"
        rows="1"
        class="block max-h-[260px] min-h-[44px] w-full resize-none bg-transparent px-2 py-1.5 text-body-lg leading-relaxed text-neutral-800 outline-none"
        @input="onInput"
        @keydown.ctrl.enter.prevent="submitEdit"
        @keydown.meta.enter.prevent="submitEdit"
        @keydown.esc.prevent="cancelEdit"
      />
      <div class="mt-1 flex items-center gap-2 px-1">
        <span
          v-if="laterCount > 0"
          class="min-w-0 flex-1 truncate text-caption text-neutral-500"
          :title="`发送后将删除该消息之后的 ${laterCount} 条消息`"
        >
          发送后将删除此后的 {{ laterCount }} 条消息
        </span>
        <span
          v-else-if="message.images?.length"
          class="min-w-0 flex-1 truncate text-caption text-neutral-500"
        >
          {{ message.images.length }} 张图片会一起重发
        </span>
        <span v-else class="flex-1" />
        <button
          class="flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-body-sm text-neutral-600 transition-colors hover:bg-surface-hover"
          @click="cancelEdit"
        >
          <X class="h-3.5 w-3.5" />
          取消
        </button>
        <button
          class="cursor-pointer rounded-lg bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="!draft.trim() && !message.images?.length && !message.references?.length"
          title="保存并重新发送（Ctrl/⌘ + Enter）"
          @click="submitEdit"
        >
          保存并发送
        </button>
      </div>
    </div>

    <!-- 悬浮快捷操作：复制 / 编辑（消息下方，右对齐） -->
    <div
      v-if="!editing"
      class="mt-1 flex h-6 items-center gap-0.5 opacity-0 pointer-events-none transition-opacity group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
    >
      <button v-if="message.content.trim()" :class="actionBtn" title="复制消息" @click="copy">
        <Check v-if="copied" class="h-3.5 w-3.5 text-green-600" />
        <Copy v-else class="h-3.5 w-3.5" />
      </button>
      <button
        v-if="editable"
        :class="actionBtn"
        title="编辑并重新发送"
        @click="startEdit"
      >
        <Pencil class="h-3.5 w-3.5" />
      </button>
    </div>

    <!-- 大图预览：点遮罩 / Esc 关闭 -->
    <ImageLightbox :image="previewImage" @close="previewImage = null" />
  </div>
</template>
