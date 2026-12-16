import { ref, watch, type Ref } from 'vue'
import { BUILTIN_ENGINE_WIRES, type EngineWire } from '../types/engine'

// 同源窗口共享偏好，不共享会话。每个工作区单独写，避免并发修改相互覆盖。
function enginePreference(scope: string): Ref<EngineWire | null> {
  const key = `lightr.workspace.${scope}.defaultAgent`
  function read() {
    try {
      const wire = localStorage.getItem(key)
      return BUILTIN_ENGINE_WIRES.find((id) => id === wire) ?? null
    } catch {
      return null
    }
  }

  const value = ref(read())
  const stop = watch(value, (wire) => {
    if (wire === read()) return
    try {
      if (wire === null) localStorage.removeItem(key)
      else localStorage.setItem(key, wire)
    } catch {
      // 禁用本地存储时仍保留本窗口的偏好。
    }
  }, { flush: 'sync' })
  function sync(event: StorageEvent) {
    if (event.key === key || event.key === null) value.value = read()
  }
  window.addEventListener('storage', sync)
  import.meta.hot?.dispose(() => {
    stop()
    window.removeEventListener('storage', sync)
  })
  return value
}

export const codingDefault = enginePreference('coding')
export const officeDefault = enginePreference('office')
// 桌面端全局引擎以 settings.json 为准；镜像用于通知其他窗口和浏览器 mock。
export const globalDefault = enginePreference('global')
