// 幻灯片草稿磁盘缓存：桌面端通过 Tauri IPC 读写本机文件，浏览器与旧测试 mock 回退 localStorage。
// why: 含图片的 PPT 草稿会超过 localStorage 容量；异步 IPC 必须按 key 串行，避免乱序覆盖。
import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/isTauri'

type CacheBackend = 'unknown' | 'desktop' | 'compat'

const rawStorage = typeof Storage === 'undefined'
  ? null
  : {
      getItem: Storage.prototype.getItem,
      setItem: Storage.prototype.setItem,
      removeItem: Storage.prototype.removeItem,
    }

function rawGetItem(key: string): string | null {
  if (!rawStorage) throw new Error('当前环境不支持本地存储')
  return rawStorage.getItem.call(window.localStorage, key)
}

function rawSetItem(key: string, value: string): void {
  if (!rawStorage) throw new Error('当前环境不支持本地存储')
  rawStorage.setItem.call(window.localStorage, key, value)
}

function rawRemoveItem(key: string): void {
  if (!rawStorage) throw new Error('当前环境不支持本地存储')
  rawStorage.removeItem.call(window.localStorage, key)
}

function removeLegacyCopy(key: string): void {
  try {
    rawRemoveItem(key)
  } catch {
    // 磁盘已保存成功，旧 localStorage 副本清理失败不应让保存失败。
  }
}

let backend: CacheBackend = 'unknown'
const tails = new Map<string, Promise<void>>()

/** 同一 key 严格串行；tail 不保留任务返回值，完成后从 map 移除，避免缓存大字符串。 */
function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = tails.get(key)
  const result = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(task)
  const tail = result.then(() => undefined)
  tails.set(key, tail)
  const cleanup = () => {
    if (tails.get(key) === tail) tails.delete(key)
  }
  void tail.then(cleanup, cleanup)
  return result
}

/** 真实桌面端通过 __TAURI_INTERNALS__.metadata 识别；仅旧测试 mock 才允许回退 localStorage。 */
function isRealDesktop(): boolean {
  if (!isTauri()) return false
  const internals = (window as unknown as { __TAURI_INTERNALS__?: { metadata?: unknown } }).__TAURI_INTERNALS__
  return !!internals && typeof internals === 'object' && internals.metadata != null
}

function validateLegacySlideValue(key: string, value: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(`无法迁移旧的幻灯片草稿（${key}）：内容不是有效的 JSON`)
  }
  if (parsed === null) {
    throw new Error(`无法迁移旧的幻灯片草稿（${key}）：内容格式不正确`)
  }
}

/** 磁盘明确返回 null 时，每个 key 独立校验并迁移旧 localStorage 草稿，读回一致后才删除旧值。 */
async function migrateLegacy(key: string): Promise<string | null> {
  const legacy = rawGetItem(key)
  if (legacy === null) return null
  validateLegacySlideValue(key, legacy)
  const strict = isRealDesktop() || backend === 'desktop'

  if (strict) {
    await invoke('slide_cache_write', { key, value: legacy })
    const echoed: unknown = await invoke('slide_cache_read', { key })
    if (echoed !== legacy) throw new Error('幻灯片缓存写入校验失败')
    rawRemoveItem(key)
    return legacy
  }

  try {
    await invoke('slide_cache_write', { key, value: legacy })
    const echoed: unknown = await invoke('slide_cache_read', { key })
    if (echoed !== legacy) {
      backend = 'compat'
      return legacy
    }
  } catch {
    backend = 'compat'
    return legacy
  }
  backend = 'desktop'
  rawRemoveItem(key)
  return legacy
}

async function readOperation(key: string): Promise<string | null> {
  if (!isTauri()) return rawGetItem(key)
  if (!isRealDesktop() && backend === 'compat') return rawGetItem(key)

  let diskValue: unknown
  if (isRealDesktop() || backend === 'desktop') {
    diskValue = await invoke('slide_cache_read', { key })
  } else {
    try {
      diskValue = await invoke('slide_cache_read', { key })
    } catch {
      backend = 'compat'
      return rawGetItem(key)
    }
    if (diskValue === undefined) {
      backend = 'compat'
      return rawGetItem(key)
    }
  }

  if (diskValue !== null && typeof diskValue !== 'string') {
    if (!isRealDesktop() && backend === 'unknown') {
      backend = 'compat'
      return rawGetItem(key)
    }
    throw new Error('幻灯片缓存读取失败：返回值格式不正确')
  }
  if (typeof diskValue === 'string') {
    if (!isRealDesktop() && backend === 'unknown') backend = 'desktop'
    return diskValue
  }
  return migrateLegacy(key)
}

async function writeOperation(key: string, value: string): Promise<void> {
  if (typeof value !== 'string') throw new TypeError('幻灯片缓存内容必须是字符串')
  if (!isTauri()) {
    rawSetItem(key, value)
    return
  }
  if (!isRealDesktop() && backend === 'compat') {
    rawSetItem(key, value)
    return
  }
  if (isRealDesktop() || backend === 'desktop') {
    await invoke('slide_cache_write', { key, value })
    removeLegacyCopy(key)
    return
  }

  try {
    await invoke('slide_cache_write', { key, value })
  } catch {
    backend = 'compat'
    rawSetItem(key, value)
    return
  }
  let echoed: unknown
  try {
    echoed = await invoke('slide_cache_read', { key })
  } catch {
    backend = 'compat'
    rawSetItem(key, value)
    return
  }
  if (echoed === value) {
    backend = 'desktop'
    removeLegacyCopy(key)
    return
  }
  backend = 'compat'
  void invoke('slide_cache_remove', { key }).catch(() => undefined)
  rawSetItem(key, value)
}

async function removeOperation(key: string): Promise<void> {
  if (!isTauri()) {
    rawRemoveItem(key)
    return
  }
  if (!isRealDesktop() && backend === 'compat') {
    rawRemoveItem(key)
    return
  }
  if (isRealDesktop() || backend === 'desktop') {
    let failure: unknown
    try {
      await invoke('slide_cache_remove', { key })
    } catch (error) {
      failure = error
    }
    removeLegacyCopy(key)
    if (failure) throw failure
    return
  }

  try {
    await invoke('slide_cache_remove', { key })
  } catch {
    backend = 'compat'
  }
  rawRemoveItem(key)
}

/** 读取幻灯片缓存；桌面端磁盘无记录时才校验并迁移旧 localStorage，读写错误直接抛出。 */
export function readSlideCache(key: string): Promise<string | null> {
  return enqueue(key, () => readOperation(key))
}

/** 写入幻灯片缓存；桌面端真正写失败直接 reject，绝不降级写入 localStorage。 */
export function writeSlideCache(key: string, value: string): Promise<void> {
  return enqueue(key, () => writeOperation(key, value))
}

/** 删除幻灯片缓存；桌面端同时清理磁盘记录与旧的 localStorage 副本。 */
export function removeSlideCache(key: string): Promise<void> {
  return enqueue(key, () => removeOperation(key))
}

/** 等待指定 key 当前最后一条排队操作完成；该操作失败时同样 reject。 */
export async function flushSlideCache(key: string): Promise<void> {
  const tail = tails.get(key)
  if (tail) await tail
}
