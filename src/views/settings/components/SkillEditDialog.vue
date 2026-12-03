<script setup lang="ts">
// 新建 / 编辑技能：新建时以 Markdown 方式输入 名称 / 描述 / 具体内容，
// 内容作为 SKILL.md 正文；frontmatter 由名称与描述自动生成。
// 编辑时只改元信息（名称 / 描述 / 启用），不改写已有 SKILL.md 正文。
// 保存经 skills store（不直接 invoke）；失败在对话框内显示中文原因。
import { ref, watch } from 'vue'
import { NForm, NFormItem, NInput, NModal, NSwitch } from 'naive-ui'
import { LoaderCircle } from 'lucide-vue-next'
import type { SkillView } from '../../../types/skills'
import { skillErrorMessage } from '../../../types/skills'
import { useSkillsStore } from '../../../stores/skills'

const props = defineProps<{
  open: boolean
  /** 编辑对象；null = 新建 */
  skill: SkillView | null
}>()

const emit = defineEmits<{
  close: []
  saved: [skill: SkillView]
}>()

const store = useSkillsStore()

const name = ref('')
const description = ref('')
const content = ref('')
const enabled = ref(true)
const saving = ref(false)
const errorText = ref<string | null>(null)

const CONTENT_PLACEHOLDER = `## 适用场景

描述什么时候应该使用这个技能。

## 步骤

1. 第一步
2. 第二步`

watch(
  () => props.open,
  (open) => {
    if (!open) return
    errorText.value = null
    name.value = props.skill?.name ?? ''
    description.value = props.skill?.description ?? ''
    content.value = ''
    enabled.value = props.skill?.enabled ?? true
  },
)

function close() {
  if (saving.value) return
  emit('close')
}

function onUpdateShow(value: boolean) {
  if (!value) close()
}

async function save() {
  errorText.value = null
  const display = name.value.trim()
  if (!display) {
    errorText.value = '技能名称不能为空'
    return
  }
  saving.value = true
  try {
    const saved = props.skill
      ? await store.update(props.skill.id, {
          name: display,
          description: description.value.trim(),
          enabled: enabled.value,
        })
      : await store.create(display, description.value.trim(), content.value)
    emit('saved', saved)
    emit('close')
  } catch (err) {
    errorText.value = skillErrorMessage(err)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="props.open"
    preset="card"
    :title="props.skill ? '编辑技能' : '新建技能'"
    :style="{ width: '600px' }"
    :mask-closable="!saving"
    :close-on-esc="!saving"
    @update:show="onUpdateShow"
  >
    <NForm label-placement="top" :show-require-mark="false">
      <NFormItem label="名称" required>
        <NInput
          v-model:value="name"
          placeholder="例如：Markdown 周报"
          :maxlength="64"
          :disabled="saving"
          @keyup.enter="save"
        />
      </NFormItem>

      <NFormItem label="描述">
        <NInput
          v-model:value="description"
          type="textarea"
          placeholder="一句话说明这个技能做什么、什么时候用"
          :autosize="{ minRows: 3, maxRows: 6 }"
          :maxlength="400"
          show-count
          :disabled="saving"
        />
      </NFormItem>

      <NFormItem v-if="!props.skill" label="具体内容">
        <div class="w-full">
          <NInput
            v-model:value="content"
            type="textarea"
            :placeholder="CONTENT_PLACEHOLDER"
            :autosize="{ minRows: 10, maxRows: 18 }"
            :disabled="saving"
          />
          <p class="mt-1 text-caption leading-4 text-neutral-500">
            使用 Markdown 编写技能正文，将写入
            <code class="font-mono">SKILL.md</code>；frontmatter 由名称与描述自动生成。
          </p>
        </div>
      </NFormItem>

      <NFormItem v-if="props.skill" label="启用">
        <div class="flex items-center gap-2">
          <NSwitch v-model:value="enabled" :disabled="saving" />
          <span class="text-caption leading-4 text-neutral-500">
            停用后不再同步到任何 Agent；已存在的链接会在下次同步时移除。
          </span>
        </div>
      </NFormItem>
    </NForm>

    <p v-if="errorText" class="rounded-md bg-red-50 px-2.5 py-1.5 text-caption text-red-600">
      {{ errorText }}
    </p>

    <template #footer>
      <div class="flex justify-end gap-2">
        <button
          class="cursor-pointer rounded-md border border-line px-3 py-1.5 text-body-sm text-neutral-700 transition-colors hover:bg-surface-panel disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="saving"
          @click="close"
        >
          取消
        </button>
        <button
          class="flex cursor-pointer items-center gap-1.5 rounded-md bg-neutral-900 px-3 py-1.5 text-body-sm text-white transition-colors hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="saving || !name.trim()"
          @click="save"
        >
          <LoaderCircle v-if="saving" class="h-3.5 w-3.5 animate-spin" />
          {{ props.skill ? '保存' : '创建' }}
        </button>
      </div>
    </template>
  </NModal>
</template>
