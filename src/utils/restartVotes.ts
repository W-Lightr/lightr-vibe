export interface Vote { id: string; label: string; safe: boolean }

/** 一次重启请求只接受每个窗口的首次回复，任一拒绝或超时都应中止。 */
export function restartVotes(id: string, labels: Set<string>) {
  const pending = new Set(labels)
  let finish: (safe: boolean) => void
  const ready = new Promise<boolean>(resolve => { finish = resolve })
  return {
    ready,
    cancel: () => finish(false),
    receive(vote: Vote) {
      if (vote.id !== id || !pending.delete(vote.label)) return
      if (!vote.safe || !pending.size) finish(vote.safe)
    },
  }
}
