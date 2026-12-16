import { computed, ref } from 'vue'

type Appearance = 'light' | 'dark'
const key = 'lightr.appearance'
const mode = ref<Appearance>('light')

function apply(value: string | null) {
  mode.value = value === 'dark' ? 'dark' : 'light'
  document.documentElement.dataset.theme = mode.value
}

function setAppearance(value: Appearance) {
  apply(value)
  try {
    localStorage.setItem(key, value)
  } catch {
    // 存储不可用时仍允许在当前窗口切换。
  }
}

function syncAppearance(event?: StorageEvent) {
  if (event?.key && event.key !== key) return
  try {
    apply(localStorage.getItem(key))
  } catch {
    apply(null)
  }
}

syncAppearance()
window.addEventListener('storage', syncAppearance)
if (import.meta.hot) {
  import.meta.hot.dispose(() => window.removeEventListener('storage', syncAppearance))
}

const isDark = computed(() => mode.value === 'dark')

export function useAppearance() {
  return { isDark, setAppearance }
}
