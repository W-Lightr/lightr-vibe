<script setup lang="ts">
// 导入本地技能目录：Tauri 走原生目录对话框（fsService），浏览器模式添加示例技能。
// 选定路径后调用 skills store 的 importDir；成功后由父级刷新卡片。
import { computed, ref, watch } from 'vue'
import { NModal } from 'naive-ui'
import { FolderClosed, LoaderCircle } from 'lucide-vue-next'
import type { SkillView } from '../../../types/skills'
import { skillErrorMessage } from '../../../types/skills'
import { fsService } from '../../../services/fsService'
import { useSkillsStore } from '../../../stores/skills'
import { isTauri } from '../../../utils/isTauri'

const props = defineProps<{ open: boolean }>()

const emit = defineEmits<{
  close: []
  imported: [skill: SkillView]
}>()

const store = useSkillsStore()
const browserMode = computed(() => !isTauri())

const selected = ref('')
const importing = ref(false)
const errorText = ref<string | null>(null)

const MOCK_PATH = 'C:\\mock-skills\\team-digest'

watch(
  () => props.open,
  (open) => {
    if (!open) return
    errorText.value = null
    // 浏览器模式给一条示例路径，保证「选择 → 导入」可完整体验
    selected.value = browserMode.value ? MOCK_PATH : ''
  },
)

async function pickDir() {
  errorText.value = null
  if (browserMode.value) {
    selected.value = MOCK_PATH
    return
  }
  try {
    const picked = await fsService.pickFolder()
    if (picked) selected.value = picked
  } catch (err) {
    errorText.value = skillErrorMessage(err)
  }
}

function close() {
  if (importing.value) return
  emit('close')
}

function onUpdateShow(value: boolean) {
  if (!value) close()
}

async function importSkill() {
  if (!selected.value) return
  errorText.value = null
  importing.value = true
  try {
    const skill = await store.importDir(selected.value)
    emit('imported', skill)
    emit('close')
  } catch (err) {
    errorText.value = skillErrorMessage(err)
  } finally {
    importing.value = false
  }
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    title="导入技能目录"
    :style="{ width: '480px' }"
    :mask-closable="!importing"
    :close-on-esc="!importing"
    @update:show="onUpdateShow"
  >
    <p class="text-body-sm leading-5 text-neutral-500">
      选择一个包含 <code class="rounded bg-neutral-100 px-1 font-mono text-caption">SKILL.md</code>
      的本地目录，内容会复制到技能源目录
      <code class="rounded bg-neutral-100 px-1 font-mono text-caption">~/.lightr-vibe/lightr-vibe/skills</code>。
    </p>

    <!-- 已选路径 -->
    <div class="mt-3 flex items-center gap-2 rounded-md border border-line px-2.5 py-2">
      <FolderClosed class="h-4 w-4 shrink-0 text-neutral-500" />
      <span class="min-w-0 flex-1 truncate font-mono text-caption" :class="selected ? 'text-neutral-700' : 'text-neutral-500'">
        {{ selected || '尚未选择目录' }}
      </span>
      <button
        class="shrink-0 cursor-pointer rounded-md border border-line px-2 py-1 text-caption text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
        :disabled="importing"
        @click="pickDir"
      >
        选择目录
      </button>
    </div>

    <p v-if="browserMode" class="mt-1.5 text-micro leading-4 text-neutral-500">
      浏览器模式不会访问磁盘，导入会添加一条示例技能用于预览。
    </p>
    <p v-else class="mt-1.5 text-micro leading-4 text-neutral-500">
      导入不会修改原目录；目标位置已存在同名技能时会提示冲突。
    </p>

    <p v-if="errorText" class="mt-2 rounded-md bg-red-50 px-2.5 py-1.5 text-caption text-red-600">
      {{ errorText }}
    </p>

    <template #footer>
      <div class="flex justify-end gap-2">
        <button
          class="cursor-pointer rounded-md border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="importing"
          @click="close"
        >
          取消
        </button>
        <button
          class="flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="importing || !selected"
          @click="importSkill"
        >
          <LoaderCircle v-if="importing" class="h-3.5 w-3.5 animate-spin" />
          导入
        </button>
      </div>
    </template>
  </NModal>
</template>
