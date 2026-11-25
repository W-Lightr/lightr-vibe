<script setup lang="ts">
// 内置 Lightr Agent（goose-acp）专属详情：内置二进制状态 + provider 设置卡。
// 该引擎无通用配置文件（config_path=None），全部配置收敛在 lightr-agent.json，
// 由 lightrAgentService 读写；保存后只在下次启动该引擎子进程时注入 GOOSE_* 环境。
import { computed, onMounted, ref } from 'vue'
import { useMessage } from 'naive-ui'
import { Eye, EyeOff, FolderOpen, Info, LoaderCircle, Save, ShieldAlert } from 'lucide-vue-next'
import type { EngineWire } from '../../../types/engine'
import type { LightrAgentSettings } from '../../../types/lightrAgent'
import { emptyLightrAgentSettings } from '../../../types/lightrAgent'
import { lightrAgentService } from '../../../services/lightrAgentService'
import { fsService } from '../../../services/fsService'
import { useAgentStore } from '../../../stores/agent'
import { useEngineStore } from '../../../stores/engine'
import PrecheckPanel from './PrecheckPanel.vue'

const props = defineProps<{
  /** 当前详情聚焦的引擎 wire */
  engineId: EngineWire
  /** 引擎图标内联 SVG（由父级映射，未知为空串） */
  iconSvg: string
}>()

const agentStore = useAgentStore()
const engineStore = useEngineStore()
const message = useMessage()

const detect = computed(() => agentStore.detectResult)
const displayName = computed(() => engineStore.agentName(props.engineId))
const binaryMissing = computed(() => !!detect.value && !detect.value.installed)

const settings = ref<LightrAgentSettings>(emptyLightrAgentSettings())
const loading = ref(false)
const saving = ref(false)
const showKey = ref(false)
/** 用户可见的短技能目录（~/.lightr-vibe/lightr-vibe/skills） */
const skillsPath = ref('')

/** 已具备最小配置（provider + model） */
const configured = computed(
  () => settings.value.provider.trim() !== '' && settings.value.model.trim() !== '',
)

/** 常用 provider 预设（仅输入提示，不限制自由填写） */
const PROVIDER_PRESETS = [
  'openai',
  'anthropic',
  'google',
  'ollama',
  'openrouter',
  'deepseek',
  'mistral',
  'xai',
]

async function load() {
  loading.value = true
  try {
    settings.value = await lightrAgentService.get()
  } catch (e) {
    message.error(`读取内置引擎设置失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    loading.value = false
  }
  try {
    skillsPath.value = await lightrAgentService.skillsDir()
  } catch {
    // 技能目录只用于展示/打开，读取失败不打断设置页
  }
}

async function openSkills() {
  if (!skillsPath.value) return
  try {
    await fsService.openFolder(skillsPath.value)
  } catch (e) {
    message.error(`打开技能目录失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function save() {
  if (saving.value) return
  if (!configured.value) {
    message.warning('请至少填写 provider 与 model')
    return
  }
  saving.value = true
  try {
    await lightrAgentService.set({
      provider: settings.value.provider.trim(),
      model: settings.value.model.trim(),
      apiKey: settings.value.apiKey.trim(),
      baseUrl: settings.value.baseUrl.trim(),
    })
    message.success('已保存，下次启动该引擎时生效')
  } catch (e) {
    message.error(`保存失败：${e instanceof Error ? e.message : String(e)}`)
  } finally {
    saving.value = false
  }
}

function resetForm() {
  settings.value = emptyLightrAgentSettings()
  showKey.value = false
}

onMounted(load)
</script>

<template>
  <div class="flex flex-col gap-3 p-4">
    <!-- 浏览器 dev 提示条（与其他引擎详情一致） -->
    <div
      v-if="agentStore.browserMode"
      class="flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-xs text-neutral-600"
    >
      <Info class="h-3.5 w-3.5 shrink-0 text-amber-400" />
      浏览器模式：数据为 mock，仅用于界面开发；真实引擎与设置需在桌面端运行。
    </div>

    <!-- 头部 -->
    <div class="flex items-center gap-3 rounded-md border border-neutral-200 bg-white p-3">
      <span
        class="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-neutral-100 text-neutral-800 [&>svg]:h-6 [&>svg]:w-6"
        v-html="props.iconSvg"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2">
          <span class="text-[13px] font-medium text-neutral-800">{{ displayName }}</span>
          <span class="rounded-md bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-600">内置</span>
          <span
            v-if="detect?.version"
            class="rounded-md bg-neutral-100 px-1.5 py-0.5 font-mono text-[10px] text-neutral-500"
          >
            v{{ detect.version }}
          </span>
        </div>
        <p class="mt-0.5 truncate text-xs text-neutral-500">
          随应用分发的编码 Agent，自带文件与命令工具；无需安装 Node 或外部 CLI。
        </p>
      </div>
    </div>

    <!-- 内置二进制缺失 -->
    <div
      v-if="binaryMissing"
      class="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700"
    >
      <ShieldAlert class="mt-0.5 h-4 w-4 shrink-0" />
      <div class="min-w-0">
        <div class="font-medium">内置引擎文件缺失</div>
        <p class="mt-1 leading-5">
          未找到随应用分发的内置引擎文件。请重新安装应用后再试。
        </p>
        <p v-if="detect?.detail" class="mt-1 break-all text-[11px] text-red-500">
          {{ detect.detail }}
        </p>
      </div>
    </div>

    <!-- 未配置提示 -->
    <div
      v-if="!configured && !loading"
      class="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700"
    >
      尚未配置 provider 与 model，发送消息前请先在下方填写。
    </div>

    <!-- 设置卡 -->
    <section class="rounded-md border border-neutral-200 bg-white">
      <div class="flex items-center justify-between border-b border-neutral-200 px-3 py-2">
        <span class="text-xs font-medium text-neutral-600">模型配置</span>
        <span class="text-[11px] text-neutral-400">保存到 ~/.lightr-vibe/lightr-vibe/lightr-agent.json</span>
      </div>

      <div class="flex flex-col gap-3 p-3">
        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-500">Provider</span>
          <input
            v-model="settings.provider"
            list="lightr-agent-providers"
            class="rounded-md border border-neutral-300 px-2 py-1.5 text-[13px] text-neutral-700 outline-none focus:border-blue-400"
            placeholder="openai / anthropic / ollama …"
            spellcheck="false"
          />
          <datalist id="lightr-agent-providers">
            <option v-for="p in PROVIDER_PRESETS" :key="p" :value="p">{{ p }}</option>
          </datalist>
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-500">Model</span>
          <input
            v-model="settings.model"
            class="rounded-md border border-neutral-300 px-2 py-1.5 text-[13px] text-neutral-700 outline-none focus:border-blue-400"
            placeholder="gpt-5-mini / claude-sonnet-4-5 …"
            spellcheck="false"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-500">API Key</span>
          <div class="flex items-center gap-2">
            <input
              v-model="settings.apiKey"
              :type="showKey ? 'text' : 'password'"
              class="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1.5 font-mono text-[12px] text-neutral-700 outline-none focus:border-blue-400"
              placeholder="sk-…（仅保存在本机应用目录）"
              autocomplete="off"
              spellcheck="false"
            />
            <button
              class="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-neutral-300 text-neutral-500 transition-colors hover:bg-neutral-100"
              :title="showKey ? '隐藏' : '显示'"
              @click="showKey = !showKey"
            >
              <EyeOff v-if="showKey" class="h-4 w-4" />
              <Eye v-else class="h-4 w-4" />
            </button>
          </div>
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-[11px] text-neutral-500">Base URL（可选）</span>
          <input
            v-model="settings.baseUrl"
            class="rounded-md border border-neutral-300 px-2 py-1.5 font-mono text-[12px] text-neutral-700 outline-none focus:border-blue-400"
            placeholder="https://api.openai.com/v1"
            spellcheck="false"
          />
          <span class="text-[11px] text-neutral-400">留空使用 provider 默认；兼容 OpenAI 的网关都填这里。</span>
        </label>

        <div class="flex items-center justify-end gap-2 pt-1">
          <button
            class="cursor-pointer rounded-md border border-neutral-300 px-3 py-1.5 text-xs text-neutral-600 transition-colors hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving || loading"
            @click="resetForm"
          >
            清空
          </button>
          <button
            class="flex cursor-pointer items-center gap-1.5 rounded-md bg-blue-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="saving || loading"
            @click="save"
          >
            <LoaderCircle v-if="saving" class="h-3.5 w-3.5 animate-spin" />
            <Save v-else class="h-3.5 w-3.5" />
            保存
          </button>
        </div>
      </div>
    </section>

    <!-- 技能目录：短路径，启动时自动同步到 goose 实际扫描的 config/skills -->
    <section class="rounded-md border border-neutral-200 bg-white">
      <div class="border-b border-neutral-200 px-3 py-2">
        <span class="text-xs font-medium text-neutral-600">技能（Skills）</span>
      </div>
      <div class="flex flex-col gap-2 p-3">
        <div class="flex items-center gap-2">
          <code
            class="min-w-0 flex-1 truncate rounded-md bg-neutral-100 px-2 py-1 font-mono text-[11px] text-neutral-600"
            :title="skillsPath"
          >
            {{ skillsPath || '~/.lightr-vibe/lightr-vibe/skills' }}
          </code>
          <button
            class="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs text-neutral-600 transition-colors hover:bg-neutral-100"
            @click="openSkills"
          >
            <FolderOpen class="h-3.5 w-3.5" />
            打开目录
          </button>
        </div>
        <p class="text-[11px] leading-4 text-neutral-400">
          把 <code class="rounded bg-neutral-100 px-1 font-mono">&lt;name&gt;/SKILL.md</code>
          放进该目录；新建或重连会话后生效。也会自动复用
          <code class="rounded bg-neutral-100 px-1 font-mono">~/.claude/skills</code>
          与项目内 <code class="rounded bg-neutral-100 px-1 font-mono">.agents/skills</code>。
        </p>
      </div>
    </section>

    <!-- 预检（诊断按钮复用现有 store.detect） -->
    <PrecheckPanel />
  </div>
</template>
