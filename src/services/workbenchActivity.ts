import { computed, ref, watch } from 'vue'
import { useSessionStore } from '../stores/session'
import { useWorkspaceStore } from '../stores/workspace'
import { useAcpPermission } from '../composables/useAcpPermission'
import { useAcpQuestion } from '../composables/useAcpQuestion'

export const statusText = { running: '运行中', waiting: '待处理', failed: '执行失败' }
interface Activity {
  id: string
  title: string
  status: keyof typeof statusText
  source: 'coding' | 'office'
}

// Only exchange transient summaries. No chat content or stale tasks on restart.
const coding = ref<Activity[]>([])
const office = ref<Activity[]>([])
export const activities = computed(() => [...coding.value, ...office.value])
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('lightr.activity') : null

function publish(source: Activity['source'], items: Activity[]) {
  channel?.postMessage({ source, items: items.map(item => ({ ...item })) })
}

export function initActivity(source: Activity['source']) {
  const own = source === 'coding' ? coding : office
  if (channel) {
    channel.onmessage = ({ data }) => {
      if (data?.source === source) return
      if (data?.request) publish(source, own.value)
      else if (Array.isArray(data?.items)) {
        const remote = source === 'coding' ? office : coding
        remote.value = data.items
      }
    }
    channel.postMessage({ source, request: true })
    window.addEventListener('pagehide', () => publish(source, []))
  }
  if (source !== 'coding') return
  const workspace = useWorkspaceStore()
  const sessions = useSessionStore()
  const permissions = useAcpPermission()
  const questions = useAcpQuestion()
  watch(() => {
    const waiting = new Set([...permissions.pending.value, ...questions.pending.value].map(e => e.connId))
    const ids = new Set([...waiting, ...workspace.generatingSessionIds])
    return [...ids].flatMap((id): Activity[] => {
      const session = sessions.get(id)
      return session ? [{ id, source, title: session.title, status: waiting.has(id) ? 'waiting' : 'running' }] : []
    })
  }, items => {
    coding.value = items
    publish('coding', items)
  }, { immediate: true })
}

export function setOfficeActivity(status: Activity['status'] | 'idle', title: string, id = 'office') {
  office.value = office.value.filter(item => item.id !== id)
  if (status !== 'idle') office.value.push({ source: 'office', status, title, id })
  publish('office', office.value)
}
