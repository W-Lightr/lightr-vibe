import type { Change } from '../../services/gitChanges'

interface Directory {
  path: string
  folders: Map<string, Directory>
  files: Change[]
  count: number
}

function directory(path: string): Directory {
  return { path, folders: new Map(), files: [], count: 0 }
}

export function buildChangeTree(files: Change[]) {
  const root = directory('')
  for (const file of files) {
    let parent = root
    for (const name of file.path.split('/').slice(0, -1)) {
      let child = parent.folders.get(name)
      if (!child) {
        child = directory(parent.path ? parent.path + '/' + name : name)
        parent.folders.set(name, child)
      }
      child.count++
      parent = child
    }
    parent.files.push(file)
  }
  return root
}

type Row =
  | { kind: 'folder'; path: string; name: string; depth: number; count: number }
  | { kind: 'file'; file: Change; depth: number }

export function changeRows(root: Directory, collapsed: Set<string>): Row[] {
  const rows: Row[] = []
  function visit(parent: Directory, depth: number) {
    for (const child of parent.folders.values()) {
      // Compact single-child paths so deep package names fit in the sidebar.
      let folder = child
      while (!folder.files.length && folder.folders.size === 1) {
        folder = folder.folders.values().next().value!
      }
      const { path, count } = folder
      const name = parent.path ? path.slice(parent.path.length + 1) : path
      rows.push({ kind: 'folder', name, path, depth, count })
      if (!collapsed.has(path)) visit(folder, depth + 1)
    }
    for (const file of parent.files) rows.push({ kind: 'file', file, depth })
  }
  visit(root, 0)
  return rows
}
