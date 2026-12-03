#!/usr/bin/env node
// Build the isolated-world agent bundle.
//
//   node browser-agent/build.mjs          write src-tauri/src/browser/js/agent.bundle.js
//   node browser-agent/build.mjs --check  rebuild in memory and compare byte-for-byte
//
// Before bundling, every vendored Playwright file is hashed and checked against
// the manifest in VENDOR.md. The build never touches the network.

import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(here, '..')
const outfile = path.join(projectRoot, 'src-tauri', 'src', 'browser', 'js', 'agent.bundle.js')
const vendorRoot = path.join(here, 'vendor', 'playwright')
const vendorManifestPath = path.join(here, 'VENDOR.md')
const check = process.argv.includes('--check')

const HASH_BEGIN = '<!-- vendor-sha256:begin -->'
const HASH_END = '<!-- vendor-sha256:end -->'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The manifest records each file as it was vendored: upstream sources keep
 * LF, while the LICENSE/NOTICE tarball copies carry CRLF. A Windows checkout
 * with `core.autocrlf=true` may hand either back with CRLF, so accept the raw
 * bytes or their LF form. The check stays about content, not checkout
 * settings.
 */
function vendorBytes(bytes) {
  return bytes.includes(0x0d)
    ? Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
    : bytes
}

async function verifyVendor() {
  const text = await readFile(vendorManifestPath, 'utf8')
  const start = text.indexOf(HASH_BEGIN)
  const end = text.indexOf(HASH_END)
  if (start < 0 || end < 0 || end <= start) {
    throw new Error('VENDOR.md is missing the vendor-sha256 manifest block')
  }
  const entries = text
    .slice(start + HASH_BEGIN.length, end)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [file, expected] = line.split(/\s+/)
      if (!file || !expected) throw new Error(`bad VENDOR.md hash line: ${line}`)
      return { file, expected }
    })
  if (entries.length === 0) throw new Error('VENDOR.md hash manifest is empty')

  for (const { file, expected } of entries) {
    const bytes = await readFile(path.join(vendorRoot, file))
    const actual = sha256(bytes)
    const normalized = sha256(vendorBytes(bytes))
    if (actual !== expected && normalized !== expected) {
      throw new Error(
        `vendored file ${file} does not match VENDOR.md (${actual} != ${expected})`,
      )
    }
  }
  return entries.length
}

async function bundle() {
  const result = await build({
    entryPoints: [path.join(here, 'src', 'index.ts')],
    outfile,
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    charset: 'utf8',
    tsconfig: path.join(here, 'tsconfig.json'),
    logLevel: 'warning',
    banner: {
      js: '/*! Lightr browser agent. Vendored portions: playwright-core 1.52.0 (Apache-2.0). See browser-agent/VENDOR.md. */',
    },
  })
  if (result.outputFiles.length !== 1) {
    throw new Error(`expected one output file, got ${result.outputFiles.length}`)
  }
  return result.outputFiles[0].contents
}

async function main() {
  const verified = await verifyVendor()
  const bytes = await bundle()
  const hash = sha256(bytes)

  if (check) {
    let committed
    try {
      committed = await readFile(outfile)
    } catch {
      throw new Error(`missing bundle ${path.relative(projectRoot, outfile)}; run pnpm browser:agent`)
    }
    if (committed.length !== bytes.length || !committed.equals(bytes)) {
      const committedHash = sha256(committed)
      let offset = 0
      const limit = Math.min(committed.length, bytes.length)
      while (offset < limit && committed[offset] === bytes[offset]) offset += 1
      throw new Error(
        `bundle is stale at byte ${offset} (committed ${committed.length}B ${committedHash}, ` +
          `fresh ${bytes.length}B ${hash}); run pnpm browser:agent`,
      )
    }
    console.log(`browser:agent check ok (${bytes.length} bytes, sha256 ${hash}, ${verified} vendor files)`)
    return
  }

  await mkdir(path.dirname(outfile), { recursive: true })
  await writeFile(outfile, bytes)
  console.log(`browser:agent wrote ${path.relative(projectRoot, outfile)}`)
  console.log(`  ${bytes.length} bytes, sha256 ${hash}, ${verified} vendor files verified`)
}

main().catch((error) => {
  console.error(`browser:agent failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
