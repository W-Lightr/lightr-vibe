import { onBeforeUnmount, onDeactivated, ref, watch } from 'vue'

interface RecognitionSession {
  lang: string
  continuous: boolean
  interimResults: boolean
  onstart: () => void
  onspeechstart: () => void
  onspeechend: () => void
  onresult: (event: { results: SpeechRecognitionResultList }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
  start(): void
  stop(): void
  abort(): void
}

type RecognitionConstructor = new () => RecognitionSession
const silenceMs = 2000
const unavailable = '在线识别不可用，请检查网络后重试'
const permissionDenied = '无法访问麦克风，请在系统或应用权限中允许麦克风访问'

export function useVoiceInput(
  sessionId: () => string,
  insert: (text: string) => void,
  warn: (message: string) => void,
) {
  const state = ref<'idle' | 'starting' | 'recording' | 'processing'>('idle')
  let active: RecognitionSession | undefined
  let deadline: ReturnType<typeof setTimeout>
  let silence: ReturnType<typeof setTimeout>
  let finalText = ''

  function cancel() {
    clearTimeout(deadline)
    clearTimeout(silence)
    const previous = active
    active = undefined
    state.value = 'idle'
    previous?.abort()
  }

  watch(sessionId, cancel, { flush: 'sync' })
  onBeforeUnmount(cancel)
  onDeactivated(cancel)

  function complete(error?: string) {
    const text = finalText.trim()
    cancel()
    if (text) insert(text)
    if (error) warn(error)
  }

  function stop() {
    if (!active || state.value !== 'recording') return
    clearTimeout(silence)
    clearTimeout(deadline)
    state.value = 'processing'
    // stop 允许服务返回最后一段文字，abort 只用于取消或清理。
    deadline = setTimeout(() => complete('语音识别超时，请重试'), 10000)
    active.stop()
  }

  function start() {
    if (active) return
    const browser = window as Window & {
      SpeechRecognition?: RecognitionConstructor
      webkitSpeechRecognition?: RecognitionConstructor
    }
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    if (!Recognition) return warn(unavailable)
    finalText = ''
    try {
      const speech = new Recognition()
      active = speech
      state.value = 'starting'
      speech.lang = 'zh-CN'
      speech.continuous = true
      speech.interimResults = true

      // 连续识别时部分浏览器只在整个会话结束时触发 speechend。
      // 中间结果也表示仍在说话，但只有最终结果能写入草稿。
      function resetSilence() {
        if (active !== speech || state.value !== 'recording') return
        clearTimeout(silence)
        silence = setTimeout(stop, silenceMs)
      }
      speech.onstart = () => {
        if (active !== speech || state.value !== 'starting') return
        clearTimeout(deadline)
        state.value = 'recording'
        deadline = setTimeout(stop, 60000)
        resetSilence()
      }
      speech.onspeechstart = resetSilence
      speech.onspeechend = resetSilence
      speech.onresult = ({ results }) => {
        if (active !== speech) return
        finalText = Array.from(results).filter(r => r.isFinal).map(r => r[0].transcript).join('')
        resetSilence()
      }
      speech.onerror = ({ error }) => {
        if (active !== speech) return
        if (error === 'no-speech') complete()
        else if (error === 'not-allowed') complete(permissionDenied)
        else if (error === 'audio-capture') complete('请检查麦克风是否可用')
        else complete(unavailable)
      }
      speech.onend = () => {
        if (active === speech) complete()
      }
      deadline = setTimeout(() => complete('麦克风启动超时，请检查权限后重试'), 30000)
      speech.start()
    } catch (error) {
      complete(error instanceof DOMException && error.name === 'NotAllowedError'
        ? permissionDenied : unavailable)
    }
  }

  return { state, start, stop, cancel }
}
