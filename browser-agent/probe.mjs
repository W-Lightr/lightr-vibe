#!/usr/bin/env node
// Real-Chromium probe for the isolated-world agent bundle.
//
// Launches the locally installed Microsoft Edge through playwright-core
// (`channel: 'msedge'`, no browser download), injects the committed bundle into
// the fixture page and checks the world API contract. Edge is the same engine
// family the app uses (WebView2).

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.resolve(here, '..', 'src-tauri', 'src', 'browser', 'js', 'agent.bundle.js')
const fixtureUrl = pathToFileURL(path.join(here, 'fixtures', 'probe.html')).href

const REF_PATTERN = /\[ref=(s\d+e\d+)\]/
const REF_ALL = /\[ref=s\d+e\d+\]/g

function stripRefs(tree) {
  return tree.replace(REF_ALL, '[ref]')
}

async function main() {
  await readFile(bundlePath)
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(fixtureUrl)
    await page.addScriptTag({ path: bundlePath, type: 'text/javascript' })

    const keys = await page.evaluate(() => Object.keys(globalThis.__lightrAgent ?? {}).sort())
    assert.deepEqual(keys, ['elementForRef', 'snapshot'], '__lightrAgent exposes exactly two methods')
    console.log('ok: __lightrAgent has exactly snapshot and elementForRef')

    const first = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 0 }))
    assert.match(first.generation, /^[0-9a-f]+\.0$/, 'generation is <token>.<epoch>')
    assert.equal(first.truncated, false, 'full snapshot is not truncated')
    assert.match(first.tree, REF_PATTERN, 'tree carries a ref')
    assert.match(first.tree, /^- (main|heading|button|link|list|textbox|paragraph)/m, 'tree looks like YAML')
    console.log(`ok: snapshot generation ${first.generation} with ${first.tree.split('\n').length} lines`)

    const ref = first.tree.match(REF_PATTERN)[1]
    const resolved = await page.evaluate(
      ({ generation, ref }) => {
        const element = globalThis.__lightrAgent.elementForRef(generation, ref)
        return element ? { tag: element.tagName, connected: element.isConnected } : null
      },
      { generation: first.generation, ref },
    )
    assert.ok(resolved, 'current ref resolves')
    assert.equal(resolved.connected, true, 'resolved element is connected')
    console.log(`ok: ref ${ref} resolves to <${resolved.tag.toLowerCase()}>`)

    const wrongGeneration = await page.evaluate(
      ({ ref }) => globalThis.__lightrAgent.elementForRef('deadbeef.0', ref),
      { ref },
    )
    assert.equal(wrongGeneration, null, 'wrong generation does not resolve')
    console.log('ok: wrong generation returns null')

    const second = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 1 }))
    assert.match(second.generation, /^[0-9a-f]+\.1$/, 'second snapshot carries epoch 1')
    const staleAfterSnapshot = await page.evaluate(
      ({ generation, ref }) => globalThis.__lightrAgent.elementForRef(generation, ref),
      { generation: first.generation, ref },
    )
    assert.equal(staleAfterSnapshot, null, 'ref from the previous snapshot generation does not resolve')
    console.log('ok: previous snapshot generation is invalidated')

    const short = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 2, maxChars: 80 }))
    assert.equal(short.truncated, true, 'maxChars=80 truncates')
    assert.ok(short.tree.length <= 80, `truncated tree stays within budget (${short.tree.length})`)
    assert.ok(short.tree.split('\n').length < first.tree.split('\n').length, 'truncation drops lines')
    console.log(`ok: maxChars=80 keeps ${short.tree.split('\n').length} lines`)

    const tooTight = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 2, maxChars: 1 }))
    assert.equal(tooTight.tree, '', 'a first line over budget yields an empty tree')
    assert.equal(tooTight.truncated, true, 'empty tree is marked truncated')
    console.log('ok: first line over budget yields empty tree with truncated=true')

    const unbounded = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 0, maxChars: 0 }))
    assert.equal(unbounded.truncated, false, 'maxChars=0 never truncates')
    assert.equal(stripRefs(unbounded.tree), stripRefs(first.tree), 'maxChars=0 returns the full tree')
    console.log('ok: maxChars=0 disables truncation')

    await page.evaluate(() => history.pushState({}, '', `${location.pathname}?moved=1`))
    const afterNavigation = await page.evaluate(
      ({ generation, ref }) => globalThis.__lightrAgent.elementForRef(generation, ref),
      { generation: unbounded.generation, ref: unbounded.tree.match(REF_PATTERN)[1] },
    )
    assert.equal(afterNavigation, null, 'changing location.href invalidates every ref')
    console.log('ok: history.pushState invalidates refs')

    console.log('browser:agent probe passed')
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(`browser:agent probe failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exit(1)
})
