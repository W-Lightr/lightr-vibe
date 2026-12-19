<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Check, X } from 'lucide-vue-next'
import { imageStudio } from '../../../services/imageStudio'
import AppSelect from '../../../components/AppSelect.vue'
import type { Channel } from '../../../types/imageStudio'

const props = defineProps<{ channel: Channel | null, needsDefault: boolean }>()
const emit = defineEmits<{ close: [], saved: [] }>()
const modal = ref<HTMLDialogElement>()
const officialUrl = 'https://api.openai.com/v1'
const capabilities = [
  ['edit', '参考图编辑'], ['size', '尺寸'], ['quality', '画质'],
  ['n', '多张生成'], ['output_format', '输出格式'], ['background', '透明背景'],
  ['n8', '最多 8 张'],
]
const officialModels = ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare']
function preset(official: boolean): Channel {
  return {
    id: crypto.randomUUID(), name: official ? 'OpenAI' : '', baseUrl: official ? officialUrl : '',
    models: official ? [...officialModels] : [], model: official ? officialModels[0] : '',
    enabled: true, isDefault: props.needsDefault, hasKey: false,
    capabilities: official ? capabilities.map(([id]) => id) : [],
  }
}
const draft = ref<Channel>(props.channel
  ? { ...props.channel, capabilities: [...props.channel.capabilities] } : preset(true))
const official = ref(draft.value.baseUrl === officialUrl)
const ids = ref(draft.value.models.join(', '))
const models = computed(() => [...new Set(ids.value.split(/[，,\s]+/).filter(Boolean))])
const apiKey = ref('')
const error = ref('')
const checked = ref(false)
const saving = ref(false)
const address = computed(() => draft.value.baseUrl.trim().replace(/\/+$/, ''))
const changedAddress = computed(() => !!props.channel && props.channel.baseUrl !== address.value)
const keepKey = computed(() => draft.value.hasKey && !changedAddress.value)

onMounted(() => modal.value?.showModal())
watch(address, () => { apiKey.value = '' })
watch(models, values => {
  if (!values.includes(draft.value.model)) draft.value.model = values[0] ?? ''
})
watch([draft, apiKey, ids], () => { error.value = ''; checked.value = false }, { deep: true })

function choosePreset(value: boolean) {
  if (official.value === value) return
  official.value = value
  draft.value = preset(value)
  ids.value = draft.value.models.join(', ')
  apiKey.value = ''
}
function validate(): string {
  if (!draft.value.name.trim()) return '请填写渠道名称'
  let url: URL
  try {
    url = new URL(address.value)
  } catch {
    return '请填写完整的 Base URL，例如 https://api.openai.com/v1'
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '请使用 HTTPS 或本机 HTTP 地址'
  if (url.username || url.password || url.search || url.hash) return '地址中不能包含账号、密钥、查询参数或片段'
  if (/\/images\/(generations|edits)$/i.test(url.pathname)) return '请移除末尾的 /images/generations 或 /images/edits'
  if (!imageStudio.isMock && !local && !keepKey.value && !apiKey.value.trim()) return '请填写该地址对应的 API Key'
  if (!models.value.length) return '请至少填写一个模型 ID'
  if (draft.value.capabilities.includes('n8') && !draft.value.capabilities.includes('n')) {
    return '开放 8 张生成前，请同时开启多张生成能力'
  }
  if (draft.value.capabilities.includes('background') && !draft.value.capabilities.includes('output_format')) {
    return '透明背景需要 PNG 或 WebP，请同时开启输出格式'
  }
  return ''
}
function check() {
  error.value = validate()
  checked.value = !error.value
}
async function save() {
  check()
  if (error.value || saving.value) return
  saving.value = true
  try {
    const channel = {
      ...draft.value, name: draft.value.name.trim(), baseUrl: address.value, models: models.value,
      isDefault: draft.value.enabled && draft.value.isDefault,
    }
    await imageStudio.save(channel, apiKey.value.trim() || undefined)
    emit('saved')
  } catch (e) {
    checked.value = false
    error.value = String(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <dialog ref="modal" aria-labelledby="channel-title" class="m-auto w-[556px] max-w-[94vw] overflow-hidden rounded-2xl border border-line bg-surface-raised text-neutral-800 shadow-elev-3"
    @cancel.prevent="!saving && emit('close')">
    <form class="flex max-h-[90vh] flex-col text-body-sm" @submit.prevent="save">
      <header class="flex items-center justify-between border-b border-line-subtle px-6 py-4">
        <h3 id="channel-title" class="text-title font-semibold">{{ channel ? '编辑生图渠道' : '添加生图渠道' }}</h3>
        <button type="button" class="cursor-pointer rounded-lg p-1 hover:bg-surface-hover" aria-label="关闭" :disabled="saving" @click="emit('close')"><X class="size-4" /></button>
      </header>
      <fieldset class="min-h-0 space-y-4 overflow-y-auto px-6 py-5" :disabled="saving">
        <div v-if="!channel" class="flex gap-1 rounded-lg bg-surface-panel p-1">
          <button v-for="option in [true, false]" :key="String(option)" type="button" :aria-pressed="official === option"
            class="flex-1 cursor-pointer rounded-md py-1.5 aria-pressed:bg-surface-raised aria-pressed:font-medium aria-pressed:shadow-elev-1" @click="choosePreset(option)">
            {{ option ? 'OpenAI 官方' : '兼容渠道' }}
          </button>
        </div>
        <label class="block">渠道名称<input v-model="draft.name" class="field" placeholder="例如，设计团队" maxlength="64" autofocus /></label>
        <label class="block">Base URL
          <input v-model="draft.baseUrl" class="field font-mono" :readonly="!channel && official" placeholder="https://example.com/v1" spellcheck="false" />
        </label>
        <label v-if="!imageStudio.isMock" class="block">API Key
          <input v-model="apiKey" type="password" class="field" autocomplete="new-password"
            :placeholder="keepKey ? '已保存，留空保持不变' : '填写渠道密钥，本机服务可留空'" />
          <span v-if="changedAddress" class="mt-1 block text-caption text-amber-700">地址已更改，请重新填写对应的密钥。</span>
        </label>
        <label class="block">模型 ID
          <input v-model="ids" class="field font-mono" placeholder="多个模型用逗号分隔" spellcheck="false" />
        </label>
        <label v-if="models.length > 1" class="block">默认模型
          <AppSelect
            block
            :model-value="draft.model"
            :options="models.map(model => ({ label: model, value: model }))"
            aria-label="默认模型"
            @update:model-value="(value: string | number) => (draft.model = String(value))"
          />
        </label>
        <div>
          <p class="mb-2">可用功能 <span class="ml-1 text-caption text-neutral-500">仅勾选所列模型都支持的功能</span></p>
          <div class="grid grid-cols-3 gap-y-2.5">
            <label v-for="[id, label] of capabilities" :key="id" class="flex cursor-pointer items-center gap-2">
              <input v-model="draft.capabilities" type="checkbox" :value="id" />{{ label }}
            </label>
          </div>
        </div>
        <div class="flex gap-6 border-t border-line-subtle pt-4">
          <label><input v-model="draft.enabled" type="checkbox" /> 启用渠道</label>
          <label><input v-model="draft.isDefault" type="checkbox" :disabled="!draft.enabled" /> 设为默认渠道</label>
        </div>
      </fieldset>
      <footer class="border-t border-line-subtle px-6 py-4">
        <p v-if="error" class="mb-3 text-red-600" role="alert">{{ error }}</p>
        <p v-else-if="checked" class="mb-3 flex items-center gap-1.5 text-neutral-600" role="status"><Check class="size-4" />格式正确，未向渠道发送请求</p>
        <div class="flex items-center gap-2">
          <button type="button" class="mr-auto cursor-pointer text-neutral-600 hover:underline" :disabled="saving" @click="check">检查配置格式</button>
          <button type="button" class="cursor-pointer rounded-lg px-4 py-2 hover:bg-surface-hover" :disabled="saving" @click="emit('close')">取消</button>
          <button type="submit" class="cursor-pointer rounded-lg bg-neutral-900 px-4 py-2 text-surface-raised hover:opacity-85" :disabled="saving">
            {{ saving ? '保存中…' : '保存渠道' }}
          </button>
        </div>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.field { display:block; width:100%; margin-top:6px; border:1px solid var(--color-line-strong); border-radius:8px; padding:7px 10px; background:var(--color-surface-raised); font-size:13px }
.field:focus { outline:3px solid var(--color-focus-ring); border-color:var(--color-neutral-500) }
input:read-only:not([type=checkbox]) { background:var(--color-surface-app); color:var(--color-neutral-500) }
input[type=checkbox] { width:15px; height:15px; vertical-align:middle; accent-color:var(--color-neutral-900) }
dialog::backdrop { background:rgb(10 12 18 / 32%) }
</style>
