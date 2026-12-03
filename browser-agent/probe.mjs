#!/usr/bin/env node
// Real-Chromium probe for the isolated-world agent bundle.
//
// Launches the locally installed Microsoft Edge through playwright-core
// (`channel: 'msedge'`, no browser download), injects the committed bundle into
// the fixture page and checks the world API contract: snapshots, refs, and the
// five actions with their failure vocabulary.
//
// Edge is the same engine family the app uses (WebView2).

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

/** The ref of the first rendered line that carries `needle` and a ref. */
function refFor(tree, needle) {
  const line = tree.split('\n').find((entry) => entry.includes(needle) && REF_PATTERN.test(entry))
  if (!line) throw new Error(`no ref for ${needle} in:\n${tree}`)
  return line.match(REF_PATTERN)[1]
}

async function main() {
  await readFile(bundlePath)
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(fixtureUrl)
    await page.addScriptTag({ path: bundlePath, type: 'text/javascript' })

    const keys = await page.evaluate(() => Object.keys(globalThis.__lightrAgent ?? {}).sort())
    assert.deepEqual(keys, ['act', 'elementForRef', 'locate', 'snapshot'], '__lightrAgent exposes four methods')
    console.log('ok: __lightrAgent has snapshot, elementForRef, act and locate')

    const first = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 0 }))
    const firstGeneration = first.generation
    assert.match(firstGeneration, /^[0-9a-f]+\.1\.0$/, 'generation is <token>.<sequence>.<epoch>')
    assert.equal(first.truncated, false, 'full snapshot is not truncated')
    assert.match(first.tree, REF_PATTERN, 'tree carries a ref')
    assert.match(first.tree, /^- (main|heading|button|link|list|textbox|paragraph)/m, 'tree looks like YAML')
    console.log(`ok: snapshot generation ${first.generation} with ${first.tree.split('\n').length} lines`)

    const ref = refFor(first.tree, 'button "Count"')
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
    assert.match(second.generation, /^[0-9a-f]+\.2\.1$/, 'second snapshot carries sequence 2 and epoch 1')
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

    // ---------------------------------------------------------------------
    // Acting
    // ---------------------------------------------------------------------

    const snap = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 1 }))
    const generation = snap.generation
    const refs = {
      count: refFor(snap.tree, 'button "Count"'),
      name: refFor(snap.tree, 'textbox "Name"'),
      save: refFor(snap.tree, 'button "Save changes"'),
      size: refFor(snap.tree, 'combobox "Size"'),
      note: refFor(snap.tree, 'textbox "Note"'),
      hover: refFor(snap.tree, 'button "Hover target"'),
      disabled: refFor(snap.tree, 'button "Disabled button"'),
      readonly: refFor(snap.tree, 'textbox "Locked"'),
      hideAfter: refFor(snap.tree, 'button "Hide after snapshot"'),
      under: refFor(snap.tree, 'button "Under"'),
      clipped: refFor(snap.tree, 'heading "Clipped heading"'),
      oldclip: refFor(snap.tree, 'heading "Legacy clipped"'),
      parked: refFor(snap.tree, 'heading "Parked off to the left"'),
      peeking: refFor(snap.tree, 'button "Peeking"'),
      stretched: refFor(snap.tree, 'link "Stretched"'),
      sronly: refFor(snap.tree, 'heading "Posted by ada"'),
    }
    const act = (target, request) =>
      page.evaluate(
        ({ generation, target, request }) => globalThis.__lightrAgent.act(generation, target, request),
        { generation, target, request },
      )
    const outcome = async (target, request) => {
      const result = await act(target, request)
      return result
    }

    // click, double click, right click
    let result = await outcome(refs.count, { kind: 'click' })
    assert.equal(result.ok, true, `click succeeds: ${JSON.stringify(result)}`)
    assert.equal(await page.evaluate(() => document.getElementById('count').dataset.n), '1', 'click increments once')

    await page.evaluate(() => {
      document.getElementById('count').addEventListener('contextmenu', (event) => {
        event.preventDefault()
        document.getElementById('count').dataset.ctx = '1'
      })
    })
    result = await outcome(refs.count, { kind: 'click', count: 2 })
    assert.equal(result.ok, true, 'double click succeeds')
    assert.equal(await page.evaluate(() => document.getElementById('count').dataset.n), '3', 'count=2 increments twice')
    result = await outcome(refs.count, { kind: 'click', button: 'right' })
    assert.equal(result.ok, true, 'right click succeeds')
    assert.equal(await page.evaluate(() => document.getElementById('count').dataset.ctx), '1', 'right click fires contextmenu')

    // hover
    result = await outcome(refs.hover, { kind: 'hover' })
    assert.equal(result.ok, true, 'hover succeeds')
    assert.equal(await page.evaluate(() => document.getElementById('hover').dataset.hovered), '1', 'hover fires mouseover')

    // type + submit
    result = await outcome(refs.name, { kind: 'type', text: 'Lightr', submit: true })
    assert.equal(result.ok, true, `type succeeds: ${JSON.stringify(result)}`)
    assert.equal(await page.evaluate(() => document.getElementById('name').value), 'Lightr', 'type replaces the value')
    assert.equal(
      await page.evaluate(() => document.getElementById('form').dataset.submitted),
      'Lightr',
      'submit presses Enter in the form',
    )

    // contenteditable type
    result = await outcome(refs.note, { kind: 'type', text: 'hello' })
    assert.equal(result.ok, true, 'type into contenteditable succeeds')
    assert.equal(await page.evaluate(() => document.getElementById('note').textContent), 'hello', 'contenteditable replaced')

    // select by value / label / no option / disabled option
    result = await outcome(refs.size, { kind: 'select', values: ['l'] })
    assert.equal(result.ok, true, 'select by value succeeds')
    assert.equal(await page.evaluate(() => document.getElementById('size').value), 'l', 'select changes the value')
    result = await outcome(refs.size, { kind: 'select', values: ['Large'] })
    assert.equal(result.ok, true, 'select by label succeeds')
    result = await outcome(refs.size, { kind: 'select', values: ['nope'] })
    assert.equal(result.ok, false, 'unknown option fails')
    assert.equal(result.code, 'no-option', `no-option: ${JSON.stringify(result)}`)
    result = await outcome(refs.size, { kind: 'select', values: ['x'] })
    assert.equal(result.ok, false, 'disabled option fails')
    assert.equal(result.code, 'disabled', `disabled option: ${JSON.stringify(result)}`)

    // failures without side effects
    const before = await page.evaluate(() => document.getElementById('count').dataset.n)
    result = await outcome(refs.disabled, { kind: 'click' })
    assert.equal(result.code, 'disabled', `disabled: ${JSON.stringify(result)}`)
    result = await outcome(refs.readonly, { kind: 'type', text: 'x' })
    assert.equal(result.code, 'not-editable', `read-only: ${JSON.stringify(result)}`)
    result = await outcome(refs.count, { kind: 'press', key: 'NotAKey' })
    assert.equal(result.code, 'unsupported', `unknown key: ${JSON.stringify(result)}`)

    await page.evaluate(() => {
      document.getElementById('hideAfter').style.display = 'none'
    })
    result = await outcome(refs.hideAfter, { kind: 'click' })
    assert.equal(result.code, 'not-visible', `hidden: ${JSON.stringify(result)}`)
    result = await outcome(refs.under, { kind: 'click' })
    assert.equal(result.code, 'obscured', `obscured: ${JSON.stringify(result)}`)
    assert.match(result.detail, /veil/, 'obscured names the cover')
    result = await outcome(refs.stretched, { kind: 'click' })
    assert.equal(result.code, 'obscured', `ancestor overlay: ${JSON.stringify(result)}`)
    assert.match(result.detail, /祖先/, 'ancestor overlay says to act on the ancestor')
    result = await outcome(refs.clipped, { kind: 'click' })
    assert.equal(result.code, 'not-visible', `clip-path erased: ${JSON.stringify(result)}`)
    result = await outcome(refs.oldclip, { kind: 'click' })
    assert.equal(result.code, 'not-visible', `clip rect erased: ${JSON.stringify(result)}`)
    result = await outcome(refs.sronly, { kind: 'click' })
    assert.equal(result.code, 'not-visible', `1px screen-reader-only: ${JSON.stringify(result)}`)
    result = await outcome(refs.parked, { kind: 'click' })
    assert.equal(result.code, 'not-visible', `parked: ${JSON.stringify(result)}`)
    assert.match(result.detail, /页面外/, 'parked is told apart from erased')
    assert.equal(
      await page.evaluate(() => document.getElementById('count').dataset.n),
      before,
      'failed actions do not touch the page',
    )

    // clipping that leaves the centre visible is still an ordinary click
    result = await outcome(refs.peeking, { kind: 'click' })
    assert.equal(result.ok, true, `partly clipped still clicks: ${JSON.stringify(result)}`)

    // ref-less presses need the snapshot, but no ref
    result = await outcome(null, { kind: 'press', key: 'PageDown' })
    assert.equal(result.ok, true, `ref-less press works: ${JSON.stringify(result)}`)
    result = await outcome(null, { kind: 'click' })
    assert.equal(result.code, 'unsupported', 'click without a ref is refused')

    // stale: wrong generation, old ref after a new snapshot, address change
    const wrongGen = await page.evaluate(
      ({ refs }) => globalThis.__lightrAgent.act('deadbeef.1', refs.count, { kind: 'click' }),
      { refs },
    )
    assert.equal(wrongGen.code, 'stale', `wrong generation: ${JSON.stringify(wrongGen)}`)

    const newer = await page.evaluate(() => globalThis.__lightrAgent.snapshot({ epoch: 1 }))
    const oldRef = await page.evaluate(
      ({ generation, ref }) => globalThis.__lightrAgent.act(generation, ref, { kind: 'click' }),
      { generation, ref: refs.count },
    )
    assert.equal(oldRef.code, 'stale', `old ref after snapshot: ${JSON.stringify(oldRef)}`)

    const currentRef = refFor(newer.tree, 'button "Count"')
    await page.evaluate(() => history.pushState({}, '', `${location.pathname}?moved=2`))
    const moved = await page.evaluate(
      ({ generation, ref }) => globalThis.__lightrAgent.act(generation, ref, { kind: 'click' }),
      { generation: newer.generation, ref: currentRef },
    )
    assert.equal(moved.code, 'stale', `address change: ${JSON.stringify(moved)}`)

    console.log('ok: actions, failure vocabulary and staleness')
    console.log('browser:agent probe passed')
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(`browser:agent probe failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
  process.exit(1)
})
