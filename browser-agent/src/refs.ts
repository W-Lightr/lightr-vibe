// Ref table for one document.
//
// A snapshot replaces the whole table. `elementForRef` only resolves a ref
// that belongs to the current snapshot generation, the current location and a
// still-connected element.

export interface RefEntry {
  element: Element
  generation: string
}

export class RefTable {
  private entries = new Map<string, RefEntry>()

  /** Replace every ref at once; old refs stop resolving immediately. */
  replaceAll(next: Map<string, Element>, generation: string): void {
    const table = new Map<string, RefEntry>()
    for (const [ref, element] of next) table.set(ref, { element, generation })
    this.entries = table
  }

  /**
   * Resolve a ref only against the snapshot generation it was issued for.
   * `isConnected` filters elements removed by the page after the snapshot.
   */
  resolve(generation: string, ref: string): Element | null {
    const entry = this.entries.get(ref)
    if (!entry) return null
    if (entry.generation !== generation) return null
    if (!entry.element.isConnected) return null
    return entry.element
  }

  clear(): void {
    this.entries = new Map()
  }
}
