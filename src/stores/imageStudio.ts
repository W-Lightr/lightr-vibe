import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { imageStudio } from '../services/imageStudio'
import type { Channel, ImageSettings, Input, Job } from '../types/imageStudio'
import { normalizeImageSize } from '../utils/imageSize'

export const useImageStudioStore = defineStore('imageStudio', () => {
  const gallery = ref(false)
  const search = ref('')
  const source = ref('')
  const modelFilter = ref('')
  const favorites = ref(false)
  const agentToolsEnabled = ref(false)
  const channels = ref<Channel[]>([])
  const jobs = ref<Job[]>([])
  const channelId = ref('')
  const model = ref('')
  const prompt = ref('')
  const reference = ref('')
  const size = ref('auto')
  const quality = ref('auto')
  const count = ref(1)
  const format = ref('png')
  const transparent = ref(false)
  const currentId = ref('')
  const selectedId = ref('')
  const pending = ref(false)
  const startedAt = ref(0)
  const error = ref('')
  const warning = ref('')
  const channel = computed(() => channels.value.find(c => c.id === channelId.value) ?? null)
  const maxCount = computed(() => supports('n8') ? 8 : 4)
  const current = computed(() => jobs.value.find(j => j.id === currentId.value) ?? null)
  const selected = computed(() => current.value?.images.find(i => i.id === selectedId.value)
    ?? current.value?.images[0] ?? null)
  const artworks = computed(() => jobs.value.flatMap(job => job.images.map(art => ({ art, job }))))
  const filtered = computed(() => {
    const term = search.value.trim().toLowerCase()
    return artworks.value.filter(({ job, art }) =>
      (!favorites.value || art.favorite) &&
      (!source.value || job.source === source.value) &&
      (!modelFilter.value || job.model === modelFilter.value) &&
      (!term || [job.prompt, job.channelName, job.model].some(s => s.toLowerCase().includes(term))),
    )
  })
  const valid = computed(() => !!channel.value && !!model.value && !!prompt.value.trim()
    && (!reference.value || supports('edit'))
    && (!supports('size') || normalizeImageSize(size.value) !== null))
  let snapshot = 0

  /** 只传递当前渠道支持的字段。 */
  function supports(key: string) {
    return channel.value?.capabilities.includes(key) ?? false
  }

  /** 更换渠道时原样保留参考图，避免静默切换为纯文生图。 */
  function selectChannel(id: string) {
    channelId.value = id
    model.value = channel.value?.model ?? ''
    count.value = Math.min(count.value, maxCount.value)
    warning.value = ''
  }

  /** 窗口重入和跨窗口通知都重新对齐主进程快照，丢弃过时请求。 */
  async function refresh() {
    const version = ++snapshot
    const [list, history, settings] = await Promise.all([
      imageStudio.channels(),
      imageStudio.history(),
      imageStudio.settings(),
    ])
    if (version !== snapshot) return
    jobs.value = history.slice().sort((a, b) => b.createdAt - a.createdAt)
    channels.value = list.filter(c => c.enabled)
    agentToolsEnabled.value = settings.agentToolsEnabled
    if (channelId.value && !channel.value) {
      selectChannel('')
      warning.value = '原渠道已停用或删除，请重新选择渠道。'
    } else if (!channelId.value && !warning.value) {
      selectChannel((channels.value.find(c => c.isDefault) ?? channels.value[0])?.id ?? '')
    } else if (channel.value && !channel.value.models.includes(model.value)) {
      model.value = channel.value.model
    }
  }

  /** Agent 工具开关同时影响独立生图窗口和渠道设置。 */
  async function setAgentToolsEnabled(enabled: boolean) {
    const settings: ImageSettings = { agentToolsEnabled: enabled }
    await imageStudio.saveSettings(settings)
    agentToolsEnabled.value = enabled
  }

  /** 复用参数只填表，不提交请求。历史不保存输入素材。 */
  function reuse(job: Job) {
    gallery.value = false
    prompt.value = job.prompt
    selectChannel(channels.value.some(c => c.id === job.channelId) ? job.channelId : '')
    if (!channel.value) warning.value = '原渠道不可用，请重新选择渠道。'
    else if (channel.value.models.includes(job.model)) model.value = job.model
    else warning.value = '原模型不可用，请确认当前模型。'
    size.value = job.size ?? 'auto'
    quality.value = job.quality ?? 'auto'
    count.value = job.n ?? 1
    count.value = Math.min(count.value, maxCount.value)
    format.value = job.outputFormat ?? 'png'
    transparent.value = job.background === 'transparent'
    reference.value = ''
  }

  /** 草稿与提交快照分离，页面关闭后仍保留本次结果。 */
  async function generate() {
    if (!valid.value || pending.value) return
    const resolvedSize = supports('size') ? normalizeImageSize(size.value) ?? undefined : undefined
    const input: Input = {
      id: crypto.randomUUID(), channelId: channelId.value, model: model.value, prompt: prompt.value.trim(),
      reference: reference.value || undefined,
      size: resolvedSize,
      n: supports('n') ? count.value : undefined,
      quality: supports('quality') ? quality.value : undefined,
      outputFormat: supports('output_format') ? format.value : undefined,
      background: supports('background') && supports('output_format') && format.value !== 'jpeg' && transparent.value
        ? 'transparent' : undefined,
    }
    startedAt.value = Date.now()
    pending.value = true
    currentId.value = input.id
    selectedId.value = ''
    error.value = ''
    try {
      const result = await imageStudio.generate(input)
      ++snapshot
      jobs.value = [result, ...jobs.value.filter(job => job.id !== result.id)]
      if (result.id === currentId.value) {
        error.value = result.error || ({
          cancelled: '已停止等待，渠道可能仍在生成并计费。',
          failed: '生成失败，请检查渠道和提示词。',
          interrupted: '生成已中断，请检查渠道状态。',
          partial: '部分图片未能保存。',
          running: '', succeeded: '',
        })[result.status]
      }
    } catch (e) {
      error.value = String(e)
    } finally {
      pending.value = false
    }
  }

  return {
    gallery, search, source, modelFilter, favorites, agentToolsEnabled, channels, jobs, channel, channelId, maxCount,
    model, prompt, reference, size, quality, count, format, transparent, currentId,
    selectedId, pending, startedAt, error, warning, current, selected, artworks, filtered, valid,
    supports, selectChannel, setAgentToolsEnabled, refresh, reuse, generate,
  }
})
