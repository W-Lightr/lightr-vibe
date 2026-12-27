// Import a redistributable subset of ppt-master into this repository, or rebuild/check the
// generated TypeScript bundle from the vendored files alone (no external checkout needed).
//
// Usage:
//   node scripts/sync-ppt-master.mjs --from D:/Code/Rust/ppt-master   # one-time import (read-only upstream)
//   node scripts/sync-ppt-master.mjs                                  # rebuild TS bundle from vendored files
//   node scripts/sync-ppt-master.mjs --check                          # fail if files/hashes/bundle drifted

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 测试可在临时目录副本中设置 PPT_MASTER_VENDOR_DIR 验证篡改/替换检测，不触碰仓库 vendored 原件。
const VENDOR_DIR = process.env.PPT_MASTER_VENDOR_DIR
  ? path.resolve(process.env.PPT_MASTER_VENDOR_DIR)
  : path.join(ROOT, 'src/assets/ppt-master')
const SKILLS_PREFIX = 'skills/ppt-master/'
const BUNDLE_FILE = process.env.PPT_MASTER_BUNDLE_FILE
  ? path.resolve(process.env.PPT_MASTER_BUNDLE_FILE)
  : path.join(ROOT, 'src/views/office/components/pptMasterBundle.ts')
const MANIFEST_FILE = path.join(VENDOR_DIR, 'manifest.json')

const LAYOUT_PACKS = ['editorial_bleed', 'presentation_core']
const STYLE_PACKS = [
  'consulting-decision',
  'academic-research',
  'product-launch',
  'narrative-keynote',
  'technical-deepdive',
  'creative-pitch',
]
const GUIDE_FILES = [
  'workflows/generate-pptx.md',
  'references/plan-core.md',
  'references/executor-base.md',
  'references/executor-image.md',
  'references/shared-standards-core.md',
]

function normalizeLf(text) {
  return text.replace(/\r\n?/g, '\n')
}

function sha256Lf(text) {
  return createHash('sha256').update(normalizeLf(text), 'utf8').digest('hex')
}

function readText(file) {
  return fs.readFileSync(file, 'utf8')
}

function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

function parseFrontmatter(text) {
  const lf = text.replace(/\r\n?/g, '\n')
  const match = lf.match(/^---\n([\s\S]*?)\n---/)
  const result = {}
  if (!match) return result
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^([a-z_]+):\s*(.+)$/)
    if (!kv) continue
    result[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '')
  }
  return result
}

function listUpstreamFiles(sourceRoot) {
  const skills = path.join(sourceRoot, SKILLS_PREFIX)
  const files = ['LICENSE']
  for (const pack of LAYOUT_PACKS) {
    const dir = path.join(skills, 'templates/layouts', pack, 'templates')
    const svgs = fs.readdirSync(dir).filter(name => name.endsWith('.svg')).sort()
      .map(name => `templates/layouts/${pack}/templates/${name}`)
    files.push(...svgs, `templates/layouts/${pack}/templates/design_spec.md`)
  }
  for (const style of STYLE_PACKS) {
    files.push(`templates/styles/${style}/templates/design_spec.md`)
  }
  files.push(...GUIDE_FILES)
  return files
}

function localRelFor(rel) {
  return rel === 'LICENSE' ? 'LICENSE' : rel
}

function describeAsset(rel, content) {
  const localPath = localRelFor(rel)
  const raw = Buffer.from(content, 'utf8')
  const base = {
    sourcePath: rel === 'LICENSE' ? 'LICENSE' : SKILLS_PREFIX + rel,
    localPath,
    sha256: sha256Bytes(raw),
    bytes: raw.byteLength,
    byteForByte: true,
    license: 'MIT',
  }
  if (rel.endsWith('.svg')) {
    const pack = rel.split('/')[2]
    const fileName = path.basename(rel, '.svg')
    const viewBox = (content.match(/\bviewBox="([^"]+)"/)?.[1] ?? '0 0 1280 720').split(/\s+/).map(Number)
    const placeholders = [...new Set([...content.matchAll(/\{\{([A-Z0-9_]+)\}\}/g)].map(m => m[1]))]
    const layoutKey = content.match(/\bdata-pptx-layout="([^"]+)"/)?.[1] ?? fileName
    const layoutName = content.match(/\bdata-pptx-layout-name="([^"]+)"/)?.[1] ?? layoutKey
    return {
      ...base,
      id: `${pack}:${layoutKey}`,
      kind: 'layout-svg',
      pack,
      layoutKey,
      layoutName,
      aspect: Math.abs(viewBox[2] / viewBox[3] - 16 / 9) < 0.01 ? '16:9' : `${viewBox[2]}:${viewBox[3]}`,
      viewBox,
      placeholders,
      pictureSlots: (content.match(/data-pptx-placeholder="picture"/g) ?? []).length,
      chartSlots: (content.match(/data-pptx-placeholder="chart"/g) ?? []).length,
      tableSlots: (content.match(/data-pptx-placeholder="table"/g) ?? []).length,
      license: 'MIT',
    }
  }
  if (rel.startsWith('templates/styles/')) {
    const fm = parseFrontmatter(content)
    const styleId = fm.style_id ?? rel.split('/')[2]
    return {
      ...base,
      id: `style:${styleId}`,
      kind: 'style-spec',
      styleId,
      summary: fm.summary ?? '',
      keywords: (fm.keywords ?? '').replace(/^\[|\]$/g, '').split(',').map(s => s.trim()).filter(Boolean),
      license: 'MIT',
    }
  }
  if (rel.endsWith('design_spec.md')) {
    const pack = rel.split('/')[2]
    return { ...base, id: `layout-spec:${pack}`, kind: 'layout-spec', pack, license: 'MIT' }
  }
  if (rel === 'LICENSE') {
    return { ...base, id: 'license:MIT', kind: 'license', license: 'MIT' }
  }
  return { ...base, id: `guide:${rel}`, kind: 'guide', license: 'MIT' }
}

function buildBundleSource(manifest, files) {
  const header = [
    '// AUTO-GENERATED by scripts/sync-ppt-master.mjs — DO NOT EDIT BY HAND.',
    '// Real ppt-master layout SVGs, style/layout specifications, execution guides and MIT license,',
    '// embedded so preview, sample pages, generation and Node tests share identical offline bytes.',
    '',
    'export interface PptMasterAssetEntry {',
    '  kind: string',
    '  id: string',
    '  localPath: string',
    '  sourcePath: string',
    '  sha256: string',
    '  bytes: number',
    '  license?: string',
    '  byteForByte?: boolean',
    '  pack?: string',
    '  layoutKey?: string',
    '  layoutName?: string',
    '  aspect?: string',
    '  viewBox?: number[]',
    '  placeholders?: string[]',
    '  pictureSlots?: number',
    '  chartSlots?: number',
    '  tableSlots?: number',
    '  styleId?: string',
    '  summary?: string',
    '  keywords?: string[]',
    '}',
    '',
    'export interface PptMasterManifest {',
    '  schemaVersion: number',
    '  hashAlgorithm: string',
    '  upstream: {',
    '    name: string; version: string; tag: string | null; repository: string',
    '    commit: string; shortCommit: string; commitDate: string',
    '    license: string; copyright: string; licensePath: string; bundledLicensePath: string; skillsRoot: string',
    '  }',
    '  provenanceNote: string',
    '  layoutPacks: { id: string; summary: string; canvasFormat: string; specSourcePath: string }[]',
    '  stylePacks: { id: string; summary: string; keywords: string[] }[]',
    '  assets: PptMasterAssetEntry[]',
    '}',
    '',
  ].join('\n')
  return header +
    `export const PPT_MASTER_MANIFEST: PptMasterManifest = ${JSON.stringify(manifest, null, 2)}\n\n` +
    `export const PPT_MASTER_LICENSE = ${JSON.stringify(files['LICENSE'] ?? '', null, 2)}\n\n` +
    `export const PPT_MASTER_FILES: Record<string, string> = ${JSON.stringify(files, null, 2)}\n`
}

function readManifestAssets() {
  return JSON.parse(readText(MANIFEST_FILE))
}

function importFrom(sourceRoot) {
  const skills = path.join(sourceRoot, SKILLS_PREFIX)
  if (!fs.existsSync(path.join(sourceRoot, 'LICENSE')) || !fs.existsSync(skills)) {
    throw new Error('Not a ppt-master repository root: ' + sourceRoot)
  }
  const rels = listUpstreamFiles(sourceRoot)
  const manifestPath = path.join(sourceRoot, 'skills/ppt-master/templates/layouts/layouts_index.json')
  const layoutsIndex = fs.existsSync(manifestPath) ? JSON.parse(readText(manifestPath)) : {}
  const git = (...gitArgs) => execFileSync('git', ['-C', sourceRoot, ...gitArgs], { encoding: 'utf8' }).trim()
  const commit = git('rev-parse', 'HEAD')
  const commitDate = git('log', '-1', '--format=%cI', commit)
  let tag = ''
  try { tag = git('describe', '--tags', '--exact-match', commit) } catch { tag = '' }
  const skillMeta = parseFrontmatter(readText(path.join(skills, 'SKILL.md')))
  const version = skillMeta.version || (tag ? tag.replace(/^v/, '') : commit.slice(0, 8))
  fs.rmSync(path.join(VENDOR_DIR, 'templates'), { recursive: true, force: true })
  fs.rmSync(path.join(VENDOR_DIR, 'workflows'), { recursive: true, force: true })
  fs.rmSync(path.join(VENDOR_DIR, 'references'), { recursive: true, force: true })
  fs.mkdirSync(VENDOR_DIR, { recursive: true })

  const files = {}
  const assets = []
  for (const rel of rels) {
    const from = rel === 'LICENSE' ? path.join(sourceRoot, 'LICENSE') : path.join(skills, rel)
    const raw = fs.readFileSync(from)
    const text = raw.toString('utf8')
    const to = path.join(VENDOR_DIR, localRelFor(rel))
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.writeFileSync(to, raw)
    files[localRelFor(rel)] = text
    assets.push(describeAsset(rel, text))
  }
  const manifest = {
    schemaVersion: 1,
    hashAlgorithm: 'sha256-raw-bytes',
    upstream: {
      name: 'ppt-master',
      version,
      tag: tag || null,
      repository: skillMeta.official_repository || 'https://github.com/hugohe3/ppt-master',
      commit,
      shortCommit: commit.slice(0, 8),
      commitDate,
      license: skillMeta.license || 'MIT',
      copyright: skillMeta.copyright || 'Copyright (c) 2025-2026 Hugo He',
      licensePath: 'LICENSE',
      bundledLicensePath: 'src/assets/ppt-master/LICENSE',
      skillsRoot: 'skills/ppt-master',
    },
    provenanceNote: 'Vendored byte-for-byte from MIT-licensed ppt-master. Includes vector-only 16:9 SVG layouts, style/layout specifications, five execution guides and LICENSE; no third-party photos, icon libraries, font binaries or brand logos.',
    layoutPacks: LAYOUT_PACKS.map(id => ({
      id,
      summary: layoutsIndex[id]?.summary ?? id,
      canvasFormat: layoutsIndex[id]?.canvas_format ?? 'ppt169',
      specSourcePath: `templates/layouts/${id}/templates/design_spec.md`,
    })),
    stylePacks: STYLE_PACKS.map(id => {
      const item = assets.find(a => a.styleId === id)
      return { id, summary: item?.summary ?? '', keywords: item?.keywords ?? [] }
    }),
    assets,
  }
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  fs.writeFileSync(BUNDLE_FILE, buildBundleSource(manifest, files), 'utf8')
  console.log(`Imported ${assets.length} ppt-master assets into ${path.relative(ROOT, VENDOR_DIR)}`)
}

function rebuildOrCheck(checkOnly, updateHashes = false) {
  const manifest = readManifestAssets()
  const files = {}
  let changed = false
  for (const asset of manifest.assets) {
    const abs = path.join(VENDOR_DIR, asset.localPath)
    if (!fs.existsSync(abs)) throw new Error('Missing vendored asset: ' + asset.localPath)
    const raw = fs.readFileSync(abs)
    const text = raw.toString('utf8')
    const hash = sha256Bytes(raw)
    if (hash !== asset.sha256) {
      if (!updateHashes) {
        throw new Error(`SHA-256 mismatch for ${asset.localPath}: manifest=${asset.sha256} actual=${hash}. Pass --update-hashes only for intentional resource replacements.`)
      }
      asset.sha256 = hash
      asset.bytes = raw.byteLength
      changed = true
    }
    files[asset.localPath] = text
  }
  const license = readText(path.join(VENDOR_DIR, 'LICENSE'))
  files.LICENSE = license
  if (updateHashes && changed) {
    fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }
  const expected = buildBundleSource(manifest, files)
  if (checkOnly) {
    if (!fs.existsSync(BUNDLE_FILE) || readText(BUNDLE_FILE) !== expected) {
      throw new Error('pptMasterBundle.ts is out of date with vendored ppt-master assets')
    }
    console.log(`ppt-master bundle verified (${manifest.assets.length} assets, commit ${manifest.upstream.commit.slice(0, 8)})`)
    return
  }
  fs.writeFileSync(BUNDLE_FILE, expected, 'utf8')
  console.log(`Rebuilt ${path.relative(ROOT, BUNDLE_FILE)} from vendored assets`)
}

const args = process.argv.slice(2)
const fromIdx = args.indexOf('--from')
if (fromIdx >= 0) {
  const source = args[fromIdx + 1]
  if (!source) throw new Error('--from requires a ppt-master path')
  importFrom(path.resolve(source))
} else {
  rebuildOrCheck(args.includes('--check'), args.includes('--update-hashes'))
}
