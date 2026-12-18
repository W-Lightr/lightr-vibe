import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/isTauri'
import { listen } from '@tauri-apps/api/event'
import type { Artwork, Channel, ImageSettings, Input, Job } from '../types/imageStudio'

const isMock = !isTauri()
const mock = () => import('./imageStudioMock')

/** 模拟态只使用内置样图，禁止向浏览器存储或转发任何密钥。 */
export const imageStudio = {
  isMock,
  async settings(): Promise<ImageSettings> {
    return isMock ? (await mock()).settings() : invoke('image_settings_get')
  },
  async saveSettings(settings: ImageSettings): Promise<void> {
    if (isMock) return (await mock()).saveSettings(settings)
    return invoke('image_settings_set', { settings })
  },
  async channels(): Promise<Channel[]> {
    return isMock ? (await mock()).channels() : invoke('image_channels')
  },
  async save(channel: Channel, apiKey?: string): Promise<void> {
    if (isMock) return (await mock()).save(channel)
    return invoke('image_save_channel', { channel, apiKey })
  },
  async deleteChannel(id: string): Promise<void> {
    if (isMock) return (await mock()).deleteChannel(id)
    return invoke('image_delete_channel', { id })
  },
  async history(): Promise<Job[]> {
    return isMock ? (await mock()).history() : invoke('image_history')
  },
  async generate(input: Input): Promise<Job> {
    return isMock ? (await mock()).generate(input) : invoke('image_generate', { input })
  },
  async cancel(id: string): Promise<void> {
    if (isMock) return (await mock()).cancel(id)
    return invoke('image_cancel', { id })
  },
  async favorite(id: string, favorite: boolean): Promise<void> {
    if (isMock) return (await mock()).favorite(id, favorite)
    return invoke('image_favorite', { id, favorite })
  },
  async remove(id: string): Promise<void> {
    if (isMock) return (await mock()).remove(id)
    return invoke('image_delete', { id })
  },
  async read(id: string, thumbnail: boolean): Promise<string> {
    return isMock ? (await mock()).read(id) : invoke('image_read', { id, thumbnail })
  },
  async download(art: Artwork): Promise<void> {
    if (isMock) return (await mock()).download(art)
    const { save } = await import('@tauri-apps/plugin-dialog')
    const extension = art.path.split('.').pop() || 'png'
    const path = await save({
      defaultPath: `Lightr-${art.id}.${extension}`,
      filters: [{ name: '图片', extensions: [extension] }],
    })
    if (path) await invoke('image_export', { id: art.id, path })
  },
  async droppedFile(path: string): Promise<File> {
    const name = path.split(/[\\/]/).pop() ?? ''
    const extension = name.split('.').pop()?.toLowerCase()
    if (!extension || !['png', 'jpeg', 'jpg', 'webp'].includes(extension)) {
      throw new Error('请选择 PNG、JPEG 或 WebP 图片')
    }
    const url = await invoke<string>('image_read_reference', { path })
    const blob = await (await fetch(url)).blob()
    return new File([blob], name, { type: blob.type })
  },
  async listen(cb: () => void): Promise<() => void> {
    if (isMock) return (await mock()).listen(cb)
    return listen('images:changed', cb)
  },
}
