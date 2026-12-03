// Ref table for one document.
//
// A snapshot replaces the whole table. `elementForRef` only resolves a ref
// that belongs to the current snapshot generation, the current location and a
// still-connected element.

export interface RefEntry {
  element: Element
  generation: string
}

/** Why a ref could not be resolved, for the agent's stale vocabulary. */
export type RefMiss = 'generation' | 'refs-replaced' | 'element-gone'

export type RefLookup =
  | { ok: true; element: Element }
  | { ok: false; reason: RefMiss }

export class RefTable {
  private entries = new Map<string, RefEntry>()

  /** Replace every ref at once; old refs stop resolving immediately. */
  replaceAll(next: Map<string, Element>, generation: string): void {
    const table = new Map<string, RefEntry>()
    for (const [ref, element] of next) table.set(ref, { element, generation })
    this.entries = table
  }

  /**
   * Resolve a ref with the reason it failed, so the world can tell an older
   * snapshot from an element that has left the page.
   */
  lookup(generation: string, ref: string): RefLookup {
    const entry = this.entries.get(ref)
    if (!entry) return { ok: false, reason: 'refs-replaced' }
    if (entry.generation !== generation) return { ok: false, reason: 'generation' }
    if (!entry.element.isConnected) return { ok: false, reason: 'element-gone' }
    return { ok: true, element: entry.element }
  }

  /** Resolve a ref only against the snapshot generation it was issued for. */
  resolve(generation: string, ref: string): Element | null {
    const found = this.lookup(generation, ref)
    return found.ok ? found.element : null
  }

  clear(): void {
    this.entries = new Map()
  }
}
