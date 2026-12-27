import { onBeforeUnmount, ref } from 'vue'
import { createId } from '../../../utils/id'
import { resolveMedia } from './slideMedia'
import { defaultMedia, imageRequest, type EditImage, type ImageRequest } from './slideVisualPlan'
import { SLIDE_THEMES, type SlideTheme } from './slideTheme'

export function useSlideImageEdit(
  edit: EditImage | undefined, theme: () => SlideTheme | undefined,
  say: (role: 'user' | 'assistant', content: string) => void,
) {
  const request = ref<ImageRequest | null>(null)
  const options = ref(defaultMedia())
  const loading = ref(false)
  const failure = ref('')
  let operation = ''
  let controller: AbortController | undefined

  function propose(text: string) {
    if (!edit || loading.value) return false
    const parsed = imageRequest(text)
    if (!parsed) return false
    say('user', text)
    request.value = parsed
    operation = createId('picture')
    options.value = defaultMedia()
    if (/我的图库|用户图库|从图库/.test(text)) {
      options.value.gallery = true
      options.value.svg = false
    } else if (/联网|网上搜索|网络搜/.test(text)) {
      options.value.web = true
      options.value.svg = false
    }
    failure.value = ''
    return true
  }

  function cancel() {
    controller?.abort()
    if (!loading.value) request.value = null
  }
  onBeforeUnmount(cancel)

  async function apply() {
    const target = request.value
    if (!edit || !target || loading.value) return
    loading.value = true
    failure.value = ''
    controller = new AbortController()
    const signal = controller.signal
    const policy = { ...options.value }
    let credit = ''
    try {
      await edit({
        ...target,
        async load(title) {
          const query = target.query.trim() || title
          const asset = await resolveMedia(query, policy, operation, new Set(), signal)
          signal.throwIfAborted()
          if (asset) {
            credit = asset.credit
            return asset
          }
          if (!policy.svg) throw new Error('没有可用图片，请调整关键词或素材来源。')
          const { illustrateSlide } = await import('./slideIllustration')
          const src = await illustrateSlide({
            topic: query, theme: theme() ?? SLIDE_THEMES[0], projectType: '', audience: '', focus: [],
            pages: [{ title: query, kind: 'content', imageQuery: query }],
          }, 0)
          signal.throwIfAborted()
          credit = '本地 SVG 插画'
          return { src, credit }
        },
      })
      const page = target.index === null ? '当前页' : '第 ' + (target.index + 1) + ' 页'
      say('assistant', '已' + ({ add: '添加', replace: '替换', delete: '删除' })[target.op] + page + '的图片。' + (credit ? '来源为' + credit + '。' : ''))
      request.value = null
    } catch (cause) {
      if (signal.aborted) request.value = null
      else failure.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      loading.value = false
      controller = undefined
    }
  }

  return { request, options, loading, failure, propose, cancel, apply }
}
