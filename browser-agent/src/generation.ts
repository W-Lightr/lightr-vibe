// generation = <world token>.<snapshot sequence>.<host epoch>
//
// The token is generated once per document (per world instance). The sequence
// distinguishes two snapshots of the same document under the same host epoch,
// so refs from the earlier one cannot be resolved against the later one's map.
// The epoch is owned by the host and increments on every main-frame commit, so
// a stale snapshot token can never be mistaken for the current document.
//
// The host reads its half back from the right: it splits at the last dot and
// parses the epoch. The rest is an opaque token to the host.

/** Bytes of randomness in a world token. */
const TOKEN_BYTES = 16

/** Hex token without a dot, so `${token}.${sequence}.${epoch}` splits unambiguously. */
export function createWorldToken(): string {
  const bytes = new Uint8Array(TOKEN_BYTES)
  crypto.getRandomValues(bytes)
  let token = ''
  for (const byte of bytes) token += byte.toString(16).padStart(2, '0')
  return token
}

/** Format the generation shown to the host; the world never parses its parts. */
export function formatGeneration(token: string, sequence: number, epoch: number): string {
  return `${token}.${sequence}.${epoch}`
}

/** Normalize a host-supplied epoch; anything unusable falls back to 0. */
export function normalizeEpoch(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  if (value < 0) return 0
  return Math.floor(value)
}
