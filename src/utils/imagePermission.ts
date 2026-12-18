import type { AcpPermissionEvent } from '../types/acp'
import type { ExecutionMode } from '../types/session'

export function isImageRequest(event: AcpPermissionEvent): boolean {
  return event.requestId.startsWith('image:')
}

// Match an engine's prior approval only if it exposes the complete image input.
// Engines that omit inputs still need an explicit confirmation at the MCP boundary.
function imageInput(event: AcpPermissionEvent): string | null {
  const raw = event.toolCall.rawInput
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const args = raw as Record<string, unknown>
  if (Object.keys(args).some((key) => !['prompt', 'size', 'n'].includes(key))) return null
  if (typeof args.prompt !== 'string' || !args.prompt.trim()) return null
  return JSON.stringify([args.prompt, args.size ?? null, args.n ?? 1])
}

const approvals = new Map<string, { input: string; expires: number }>()

export function rememberImageApproval(event: AcpPermissionEvent): void {
  const name = event.toolCall.title?.trim().toLowerCase()
  if (!name || !/^(?:mcp__)?lightr[-_]image(?:__|[.:/])image_generate$/.test(name)) return
  const input = imageInput(event)
  if (input) approvals.set(event.connId, { input, expires: Date.now() + 10_000 })
}

export function forgetImageApproval(connId: string): void {
  approvals.delete(connId)
}

export function imagePermission(event: AcpPermissionEvent, mode: ExecutionMode): 'allow' | 'reject' | 'ask' {
  const prior = approvals.get(event.connId)
  forgetImageApproval(event.connId)
  if (mode === 'auto') return 'allow'
  if (mode !== 'confirm') return 'reject'
  if (prior && prior.expires > Date.now() && prior.input === imageInput(event)) return 'allow'
  return 'ask'
}
