import { computed, onBeforeUnmount, ref } from 'vue'
import { createId } from '../../../utils/id'
import {
  formatMediaFailure, mediaFailureOf, mediaSourceLabel, primaryMediaFailure, resolveMedia,
  SlideMediaError, type MediaFailure,
} from './slideMedia'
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
  const failureDetail = ref<MediaFailure | null>(null)
  const canRetry = computed(() => Boolean(failureDetail.value?.retryable) && Boolean(request.value) && !loading.value)
  let operation = ''
  let controller: AbortController | undefined

  function newOperation() {
    operation = createId('picture')
  }

  function clearFailure() {
    failure.value = ''
    failureDetail.value = null
  }

  function propose(text: string) {
    if (!edit || loading.value) return false
    const parsed = imageRequest(text)
    if (!parsed) return false
    say('user', text)
    request.value = parsed
    newOperation()
    options.value = defaultMedia()
    if (/我的图库|用户图库|从图库/.test(text)) {
      options.value.gallery = true
      options.value.svg = false
    } else if (/联网|网上搜索|网络搜/.test(text)) {
      options.value.web = true
      options.value.svg = false
    }
    clearFailure()
    return true
  }

  function cancel() {
    controller?.abort()
    if (!loading.value) {
      request.value = null
      clearFailure()
    }
  }
  onBeforeUnmount(cancel)

  async function run() {
    const target = request.value
    if (!edit || !target || loading.value) return
    loading.value = true
    clearFailure()
    controller = new AbortController()
    const signal = controller.signal
    const policy = { ...options.value }
    let credit = ''
    let fallbackNote = ''
    try {
      await edit({
        ...target,
        async load(title) {
          const query = target.query.trim() || title
          const failures: MediaFailure[] = []
          const asset = await resolveMedia(query, policy, operation, new Set(), signal, '', failures)
          signal.throwIfAborted()
          const primary = primaryMediaFailure(failures, policy)
          if (asset) {
            credit = asset.credit
            if (primary) {
              fallbackNote = `${formatMediaFailure(primary)}；已回退为${mediaSourceLabel(asset.source)}来源。`
            }
            return asset
          }
          if (!policy.svg) {
            if (primary) throw new SlideMediaError(primary)
            throw new Error('没有可用图片，请调整关键词或素材来源。')
          }
          const { illustrateSlide } = await import('./slideIllustration')
          const src = await illustrateSlide({
            topic: query, theme: theme() ?? SLIDE_THEMES[0], projectType: '', audience: '', focus: [],
            pages: [{ title: query, kind: 'content', imageQuery: query }],
          }, 0)
          signal.throwIfAborted()
          credit = '本地 SVG 插画'
          if (primary) fallbackNote = `${formatMediaFailure(primary)}；已回退为本地 SVG 插画。`
          return { src, credit }
        },
      })
      const page = target.index === null ? '当前页' : '第 ' + (target.index + 1) + ' 页'
      const notice = fallbackNote ? '注意：' + fallbackNote : ''
      say('assistant', '已' + ({ add: '添加', replace: '替换', delete: '删除' })[target.op] + page + '的图片。'
        + (credit ? '来源为' + credit + '。' : '') + notice)
      request.value = null
      clearFailure()
    } catch (cause) {
      if (signal.aborted) {
        request.value = null
        clearFailure()
      } else {
        const detail = mediaFailureOf(cause)
        if (detail) {
          failureDetail.value = detail
          failure.value = formatMediaFailure(detail)
        } else {
          failureDetail.value = null
          failure.value = cause instanceof Error ? cause.message : String(cause)
        }
      }
    } finally {
      loading.value = false
      controller = undefined
    }
  }

  async function apply() {
    await run()
  }

  /** 仅明确失败终态且无结果时由用户主动点击：新任务号提交，可能再次计费，绝不自动触发。 */
  async function retry() {
    if (!request.value || loading.value || !failureDetail.value?.retryable) return
    newOperation()
    clearFailure()
    await run()
  }

  return { request, options, loading, failure, failureDetail, canRetry, propose, cancel, apply, retry }
}
