import type { Artwork, Channel, ImageSettings, Input, Job } from '../types/imageStudio'
import image from '../assets/workbench/image.webp'
import video from '../assets/workbench/video.webp'
import office from '../assets/workbench/office.webp'
import knowledge from '../assets/workbench/knowledge.webp'
import { saveBlob } from './fileSave'

// 纯浏览器演示，素材与凭据均不上传。刷新时只恢复脱敏元数据。
const samples = [image, video, office, knowledge]
const key = 'lightr.image-demo.v1'
const settingsKey = 'lightr.image-settings-demo.v1'
const initial: Channel = {
  id: 'demo', name: '示例渠道', baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-image-2.6-sunburst', models: ['gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'], enabled: true, isDefault: true,
  hasKey: false, capabilities: ['edit', 'size', 'quality', 'n', 'output_format', 'background'],
}
const state: { channels: Channel[], jobs: Job[] } = JSON.parse(sessionStorage.getItem(key) || 'null')
  ?? { channels: [initial], jobs: [] }
let stateSettings: ImageSettings = JSON.parse(sessionStorage.getItem(settingsKey) || 'null')
  ?? { agentToolsEnabled: false }
for (const job of state.jobs) if (job.status === 'running') job.status = 'interrupted'
const events = new EventTarget()
function changed() {
  if (!state.channels.some(channel => channel.isDefault)) {
    const first = state.channels.find(channel => channel.enabled)
    if (first) first.isDefault = true
  }
  sessionStorage.setItem(key, JSON.stringify(state))
  events.dispatchEvent(new Event('change'))
}
export function listen(cb: () => void) {
  events.addEventListener('change', cb)
  return () => events.removeEventListener('change', cb)
}

export const channels = () => structuredClone(state.channels)
export const history = () => structuredClone(state.jobs)
export const settings = () => structuredClone(stateSettings)
export function saveSettings(value: ImageSettings) {
  stateSettings = { agentToolsEnabled: value.agentToolsEnabled === true }
  sessionStorage.setItem(settingsKey, JSON.stringify(stateSettings))
  events.dispatchEvent(new Event('change'))
}
export function save(channel: Channel) {
  const value: Channel = JSON.parse(JSON.stringify(channel))
  value.isDefault = value.enabled && value.isDefault
  if (value.isDefault) state.channels.forEach(item => { item.isDefault = false })
  const index = state.channels.findIndex(c => c.id === value.id)
  if (index === -1) state.channels.push(value)
  else state.channels[index] = value
  changed()
}
export function deleteChannel(id: string) {
  state.channels = state.channels.filter(c => c.id !== id)
  changed()
}

export async function generate({ reference: _reference, ...input }: Input) {
  const channel = state.channels.find(c => c.id === input.channelId && c.enabled)
  if (!channel) throw new Error('请先启用生图渠道')
  const job: Job = {
    ...input, source: 'studio', createdAt: Date.now(), channelName: channel.name,
    status: 'running', images: [],
  }
  state.jobs.unshift(job)
  changed()
  await new Promise(resolve => setTimeout(resolve, 1100))
  if (job.status === 'running') {
    job.images = Array.from({ length: input.n ?? 1 }, (_, i) => ({
      id: crypto.randomUUID(), favorite: false, path: i + '.webp',
    }))
    job.status = 'succeeded'
    changed()
  }
  return structuredClone(job)
}
export function cancel(id: string) {
  const job = state.jobs.find(item => item.id === id)
  if (job?.status === 'running') job.status = 'cancelled'
  changed()
}
function artwork(id: string) {
  const art = state.jobs.flatMap(item => item.images).find(item => item.id === id)
  if (!art) throw new Error('作品不存在')
  return art
}
export function favorite(id: string, value: boolean) {
  artwork(id).favorite = value
  changed()
}
export function remove(id: string) {
  for (const job of state.jobs) job.images = job.images.filter(item => item.id !== id)
  state.jobs = state.jobs.filter(job => job.status !== 'succeeded' || job.images.length)
  changed()
}
async function blob(id: string) {
  const src = samples[parseInt(artwork(id).path, 10)]
  return (await fetch(src)).blob()
}
export async function read(id: string) {
  const data = await blob(id)
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(data)
  })
}
export async function download(art: Artwork) {
  await saveBlob(await blob(art.id), 'Lightr-demo.webp')
}

/** 浏览器演示：创建一条 Agent 作品，让工具卡链路无需真实渠道也能验收。 */
export function createAgentDemoArtwork(prompt: string): Artwork {
  const channel = state.channels.find(item => item.enabled) ?? initial
  const art: Artwork = {
    id: crypto.randomUUID(),
    path: '0.webp',
    favorite: false,
  }
  const job: Job = {
    id: crypto.randomUUID(),
    channelId: channel.id,
    model: channel.model,
    prompt,
    size: '1024x1024',
    n: 1,
    channelName: channel.name,
    createdAt: Date.now(),
    source: 'agent',
    status: 'succeeded',
    images: [art],
  }
  state.jobs.unshift(job)
  changed()
  return structuredClone(art)
}
