// Slide cache browser regression against real src/services/slideCache.ts and mocked Tauri IPC:
// - complete slide_cache_{read,write,remove} KV disk with metadata, key/JSON validation and atomic failures
// - >5MB draft persists on disk despite full localStorage and reopens from disk
// - consecutive legacy migrations for deck and agent keys
// - read/write failures keep the previous localStorage/disk draft
// - same-key serialization, flush waiting/failure propagation and removal
// Run against a clean Vite server: node tests/slideCacheBrowser.mjs [port]
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  const origin = 'http://localhost:' + (process.argv[2] || '1420')
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    return route.continue()
  })
  await page.goto(origin + '/test')
  const results = await page.evaluate(async () => {
    const KEY_PREFIXES = ['lightr.office.slideDraft.v2.', 'office:slide-creation:v1:office-slide-']
    const deckKey = id => `lightr.office.slideDraft.v2.${id}`
    const agentKey = id => `office:slide-creation:v1:office-slide-${id}`
    const disk = new Map()
    const fail = { read: 0, write: 0, remove: 0 }
    const inFlight = new Map()
    const maxInFlight = new Map()
    const calls = []
    const smallWrites = []
    let overlaps = 0
    let clock = 0
    let delay = () => 0

    function checkKey(key) {
      if (typeof key !== 'string' || key.length === 0 || key.length > 2048) throw new Error('bad key')
      if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error('bad key')
      const prefix = KEY_PREFIXES.find(item => key.startsWith(item))
      if (!prefix) throw new Error('bad key')
      const suffix = key.slice(prefix.length)
      if (!suffix || suffix === '.' || suffix === '..' || suffix.includes('/') || suffix.includes('\\')) {
        throw new Error('bad key')
      }
    }

    function metadataOf(key, value, parsed, previousVersion) {
      let imageCount = 0
      const visit = node => {
        if (typeof node === 'string') {
          if (node.startsWith('data:image/')) imageCount += 1
        } else if (Array.isArray(node)) {
          for (const item of node) visit(item)
        } else if (node && typeof node === 'object') {
          for (const item of Object.values(node)) visit(item)
        }
      }
      visit(parsed)
      return {
        key,
        kind: key.startsWith('office:slide-creation:v1:') ? 'agent' : 'deck',
        version: previousVersion + 1,
        bytes: new TextEncoder().encode(value).length,
        chars: value.length,
        imageCount,
        updatedAt: ++clock,
      }
    }

    async function gate(key, ms, task) {
      const active = (inFlight.get(key) || 0) + 1
      inFlight.set(key, active)
      maxInFlight.set(key, Math.max(maxInFlight.get(key) || 0, active))
      if (active > 1) overlaps += 1
      try {
        if (ms > 0) await new Promise(resolve => setTimeout(resolve, ms))
        return task()
      } finally {
        const left = (inFlight.get(key) || 1) - 1
        if (left <= 0) inFlight.delete(key)
        else inFlight.set(key, left)
      }
    }

    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      metadata: { currentWindow: { label: 'office-window' } },
      async invoke(cmd, args) {
        if (cmd === 'slide_cache_write') {
          checkKey(args?.key)
          if (typeof args.value !== 'string') throw new Error('value 必须是字符串')
          const key = args.key
          const value = args.value
          let parsed
          try {
            parsed = JSON.parse(value)
          } catch {
            throw new Error('幻灯片草稿内容不是有效的 JSON，无法写入本地缓存')
          }
          calls.push(['write', key, value.length])
          if (value.length <= 256) smallWrites.push({ key, value })
          return gate(key, delay(cmd, args), () => {
            if (fail.write > 0) {
              fail.write -= 1
              throw new Error('模拟磁盘写入失败')
            }
            const previousVersion = disk.get(key)?.metadata?.version ?? 0
            disk.set(key, { value, metadata: metadataOf(key, value, parsed, previousVersion) })
            return null
          })
        }
        if (cmd === 'slide_cache_read') {
          checkKey(args?.key)
          const key = args.key
          calls.push(['read', key])
          return gate(key, delay(cmd, args), () => {
            if (fail.read > 0) {
              fail.read -= 1
              throw new Error('模拟磁盘读取失败')
            }
            return disk.has(key) ? disk.get(key).value : null
          })
        }
        if (cmd === 'slide_cache_remove') {
          checkKey(args?.key)
          const key = args.key
          calls.push(['remove', key])
          return gate(key, delay(cmd, args), () => {
            if (fail.remove > 0) {
              fail.remove -= 1
              throw new Error('模拟磁盘删除失败')
            }
            disk.delete(key)
            return null
          })
        }
        throw new Error('unexpected ipc ' + cmd)
      },
    }

    // Unique query string creates a fresh module instance (backend state reset) while the mock disk persists.
    const freshService = tag => import(`/src/services/slideCache.ts?case=${tag}`)
    const settle = promise => promise.then(value => ({ ok: true, value }), error => ({
      ok: false, message: error instanceof Error ? error.message : String(error),
    }))

    // 1) >5MB draft on a full localStorage persists and reopens from disk.
    localStorage.clear()
    const largeKey = deckKey('cache-big')
    const oldLocalDraft = JSON.stringify({ version: 1, slides: [{ id: 'old-local' }], activeSlideId: 'old-local' })
    localStorage.setItem(largeKey, oldLocalDraft)
    const filler = 'x'.repeat(5 * 1024 * 1024 - 8192)
    localStorage.setItem('__slide_cache_test_filler__', filler)
    const bigPayload = 'A'.repeat(5 * 1024 * 1024 + 131072)
    const bigDraft = JSON.stringify({
      version: 1,
      slides: [{
        id: 'slide-big', title: '大图草稿', background: '#ffffff', notes: '', elements: [],
        images: [{ id: 'img-1', src: 'data:image/png;base64,' + bigPayload }],
      }],
      activeSlideId: 'slide-big',
      updatedAt: 1700000000000,
    })
    let localStorageFull = false
    try {
      localStorage.setItem(deckKey('cache-direct'), bigDraft)
    } catch {
      localStorageFull = true
    }
    const largeSvc = await freshService('large')
    const exportsOk = ['readSlideCache', 'writeSlideCache', 'removeSlideCache', 'flushSlideCache']
      .every(name => typeof largeSvc[name] === 'function')
    const largeWrite = await settle(largeSvc.writeSlideCache(largeKey, bigDraft))
    const largeEntry = disk.get(largeKey)
    const largeMeta = largeEntry?.metadata
    const metaAfterWrite = largeMeta && {
      key: largeMeta.key,
      kind: largeMeta.kind,
      version: largeMeta.version,
      bytesOver5mb: largeMeta.bytes > 5 * 1024 * 1024,
      charsOver5mb: largeMeta.chars > 5 * 1024 * 1024,
      imageCount: largeMeta.imageCount,
    }
    const localStorageClearedOnWrite = localStorage.getItem(largeKey) === null
    const fillerPreserved = localStorage.getItem('__slide_cache_test_filler__') === filler
    const reopenedSvc = await freshService('large-reopen')
    const reopenRead = await settle(reopenedSvc.readSlideCache(largeKey))
    const large = {
      localStorageFull,
      writeResolved: largeWrite.ok,
      storedAfterWrite: largeEntry?.value === bigDraft,
      metaAfterWrite,
      localStorageClearedOnWrite,
      fillerPreserved,
      restoredAfterReopen: reopenRead.ok && reopenRead.value === bigDraft,
      metadataStableAfterReopen: disk.get(largeKey)?.metadata?.version === largeMeta?.version,
      localStorageUntouchedAfterReopen:
        localStorage.getItem(largeKey) === null && localStorage.getItem('__slide_cache_test_filler__') === filler,
    }

    // 2) Consecutive legacy migrations for deck and agent keys.
    localStorage.clear()
    const migrateDeckKey = deckKey('migrate-deck')
    const migrateAgentKey = agentKey('migrate-agent')
    const legacyDeck = JSON.stringify({ version: 1, slides: [{ id: 'legacy-slide', elements: [] }], activeSlideId: 'legacy-slide' })
    const legacyAgent = JSON.stringify({
      runId: 'run-legacy', stage: 'template',
      transcript: [{ id: 'm1', role: 'assistant', content: '旧对话' }],
    })
    localStorage.setItem(migrateDeckKey, legacyDeck)
    localStorage.setItem(migrateAgentKey, legacyAgent)
    const migrationSvc = await freshService('migration')
    const deckMigrated = await settle(migrationSvc.readSlideCache(migrateDeckKey))
    const deckMigration = {
      returned: deckMigrated.ok && deckMigrated.value === legacyDeck,
      localStorageRemoved: localStorage.getItem(migrateDeckKey) === null,
      diskStored: disk.get(migrateDeckKey)?.value === legacyDeck,
      kind: disk.get(migrateDeckKey)?.metadata?.kind,
      agentLegacyUntouched: localStorage.getItem(migrateAgentKey) === legacyAgent,
    }
    const agentMigrated = await settle(migrationSvc.readSlideCache(migrateAgentKey))
    const agentMigration = {
      returned: agentMigrated.ok && agentMigrated.value === legacyAgent,
      localStorageRemoved: localStorage.getItem(migrateAgentKey) === null,
      diskStored: disk.get(migrateAgentKey)?.value === legacyAgent,
      kind: disk.get(migrateAgentKey)?.metadata?.kind,
    }
    const migration = { deck: deckMigration, agent: agentMigration }

    // 3) Read/write failures keep the previous draft and never degrade to localStorage.
    localStorage.clear()
    delay = () => 0
    const failureSvc = await freshService('failures')
    const legacyFailKey = deckKey('legacy-write-fail')
    const legacyOld = JSON.stringify({ version: 1, slides: [{ id: 'old' }], activeSlideId: 'old' })
    const newDraft = JSON.stringify({ version: 1, slides: [{ id: 'new' }], activeSlideId: 'new' })
    localStorage.setItem(legacyFailKey, legacyOld)
    fail.write = 1
    const legacyReadFailed = await settle(failureSvc.readSlideCache(legacyFailKey))
    const legacyReadFailure = {
      rejected: !legacyReadFailed.ok,
      message: legacyReadFailed.ok ? '' : legacyReadFailed.message,
      localStorageKept: localStorage.getItem(legacyFailKey) === legacyOld,
      diskAbsent: !disk.has(legacyFailKey),
    }
    const legacyRetry = await settle(failureSvc.readSlideCache(legacyFailKey))
    const legacyRecovery = {
      returned: legacyRetry.ok && legacyRetry.value === legacyOld,
      diskStored: disk.get(legacyFailKey)?.value === legacyOld,
      localStorageRemoved: localStorage.getItem(legacyFailKey) === null,
    }
    const legacyVersion = disk.get(legacyFailKey)?.metadata?.version
    fail.write = 1
    const desktopWriteFailed = await settle(failureSvc.writeSlideCache(legacyFailKey, newDraft))
    const desktopWriteFailure = {
      rejected: !desktopWriteFailed.ok,
      message: desktopWriteFailed.ok ? '' : desktopWriteFailed.message,
      oldDiskKept: disk.get(legacyFailKey)?.value === legacyOld,
      metadataKept: disk.get(legacyFailKey)?.metadata?.version === legacyVersion,
      localStorageNotUsed: localStorage.getItem(legacyFailKey) === null,
    }
    const afterWriteFailure = await settle(failureSvc.readSlideCache(legacyFailKey))
    const desktopReadAfterWriteFailure = {
      returnedOld: afterWriteFailure.ok && afterWriteFailure.value === legacyOld,
    }
    fail.read = 1
    const desktopReadFailed = await settle(failureSvc.readSlideCache(legacyFailKey))
    const desktopReadFailure = {
      rejected: !desktopReadFailed.ok,
      message: desktopReadFailed.ok ? '' : desktopReadFailed.message,
      diskKept: disk.get(legacyFailKey)?.value === legacyOld,
    }
    const desktopReadRecoveryRaw = await settle(failureSvc.readSlideCache(legacyFailKey))
    const desktopReadRecovery = {
      returnedOld: desktopReadRecoveryRaw.ok && desktopReadRecoveryRaw.value === legacyOld,
    }

    const directFailKey = deckKey('direct-write-fail')
    const directOld = JSON.stringify({ version: 1, slides: [{ id: 'direct-old' }], activeSlideId: 'direct-old' })
    const directNew = JSON.stringify({ version: 1, slides: [{ id: 'direct-new' }], activeSlideId: 'direct-new' })
    localStorage.setItem(directFailKey, directOld)
    const directSvc = await freshService('direct-write-fail')
    fail.write = 1
    const directWriteFailed = await settle(directSvc.writeSlideCache(directFailKey, directNew))
    const directWriteFailure = {
      rejected: !directWriteFailed.ok,
      message: directWriteFailed.ok ? '' : directWriteFailed.message,
      localStorageKept: localStorage.getItem(directFailKey) === directOld,
      diskAbsent: !disk.has(directFailKey),
    }
    const directReadAfter = await settle(directSvc.readSlideCache(directFailKey))
    const directRecovery = {
      returnedOld: directReadAfter.ok && directReadAfter.value === directOld,
      diskStored: disk.get(directFailKey)?.value === directOld,
      localStorageRemoved: localStorage.getItem(directFailKey) === null,
    }

    const invalidKey = deckKey('invalid-legacy')
    localStorage.setItem(invalidKey, '{ broken')
    const invalidSvc = await freshService('invalid-legacy')
    const invalidLegacyRaw = await settle(invalidSvc.readSlideCache(invalidKey))
    const invalidLegacy = {
      rejected: !invalidLegacyRaw.ok,
      message: invalidLegacyRaw.ok ? '' : invalidLegacyRaw.message,
      localStorageKept: localStorage.getItem(invalidKey) === '{ broken',
      diskAbsent: !disk.has(invalidKey),
    }
    const failures = {
      legacyReadFailure, legacyRecovery, desktopWriteFailure, desktopReadAfterWriteFailure,
      desktopReadFailure, desktopReadRecovery, directWriteFailure, directRecovery, invalidLegacy,
    }

    // 4) Same-key ordering and flush semantics.
    localStorage.clear()
    const serialSvc = await freshService('serial')
    const serialKey = deckKey('serial')
    delay = (cmd, args) => {
      if (cmd !== 'slide_cache_write' || args?.key !== serialKey) return 0
      if (args.value === '{"v":1}') return 60
      if (args.value === '{"v":2}') return 25
      if (args.value === '{"v":3}') return 5
      if (args.value === '{"v":"flush"}') return 50
      if (args.value === '{"v":"fail-flush"}') return 20
      return 0
    }
    const [r1, r2, r3, rRead] = await Promise.all([
      settle(serialSvc.writeSlideCache(serialKey, '{"v":1}')),
      settle(serialSvc.writeSlideCache(serialKey, '{"v":2}')),
      settle(serialSvc.writeSlideCache(serialKey, '{"v":3}')),
      settle(serialSvc.readSlideCache(serialKey)),
    ])
    const serialOrder = smallWrites
      .filter(item => item.key === serialKey && ['{"v":1}', '{"v":2}', '{"v":3}'].includes(item.value))
      .map(item => item.value)
    const serial = {
      writesOk: r1.ok && r2.ok && r3.ok,
      order: serialOrder,
      maxInFlight: maxInFlight.get(serialKey) || 0,
      overlaps,
      queuedRead: rRead.ok ? rRead.value : null,
      diskValue: disk.get(serialKey)?.value,
      metadataVersion: disk.get(serialKey)?.metadata?.version,
    }

    let flushSettled = false
    const flushWrite = serialSvc.writeSlideCache(serialKey, '{"v":"flush"}')
      .then(() => { flushSettled = true })
    await serialSvc.flushSlideCache(serialKey)
    const flushAfterAwait = {
      waited: flushSettled,
      diskValue: disk.get(serialKey)?.value,
      metadataVersion: disk.get(serialKey)?.metadata?.version,
      inFlight: inFlight.get(serialKey) || 0,
    }
    await flushWrite

    fail.write = 1
    const failFlushWrite = serialSvc.writeSlideCache(serialKey, '{"v":"fail-flush"}')
    const [failFlushWriteOutcome, failFlushOutcome] = await Promise.all([
      settle(failFlushWrite),
      settle(serialSvc.flushSlideCache(serialKey)),
    ])
    const flushFailure = {
      writeRejected: !failFlushWriteOutcome.ok,
      flushRejected: !failFlushOutcome.ok,
      sameError: !failFlushWriteOutcome.ok && !failFlushOutcome.ok
        && failFlushOutcome.message === failFlushWriteOutcome.message,
      diskKeptPrevious: disk.get(serialKey)?.value === '{"v":"flush"}',
      metadataVersionKept: disk.get(serialKey)?.metadata?.version === flushAfterAwait.metadataVersion,
    }
    delay = () => 0
    serial.flushAfterAwait = flushAfterAwait
    serial.flushFailure = flushFailure

    // 5) Deletion removes disk + localStorage, is idempotent and preserves disk on failure.
    localStorage.setItem(serialKey, '{"stale":true}')
    const removedFirst = await settle(serialSvc.removeSlideCache(serialKey))
    const afterDeleteRead = await settle(serialSvc.readSlideCache(serialKey))
    const desktopDelete = {
      resolved: removedFirst.ok,
      diskGone: !disk.has(serialKey),
      localStorageGone: localStorage.getItem(serialKey) === null,
      readNull: afterDeleteRead.ok && afterDeleteRead.value === null,
    }
    const removedAgain = await settle(serialSvc.removeSlideCache(serialKey))
    const deleteIdempotent = removedAgain.ok && !disk.has(serialKey)

    const deleteFailKey = deckKey('delete-fail')
    const keepDraft = JSON.stringify({ version: 1, slides: [{ id: 'keep' }], activeSlideId: 'keep' })
    const keepWrite = await settle(serialSvc.writeSlideCache(deleteFailKey, keepDraft))
    fail.remove = 1
    const removeFailed = await settle(serialSvc.removeSlideCache(deleteFailKey))
    const readKeep = await settle(serialSvc.readSlideCache(deleteFailKey))
    const deleteFailure = {
      writeOk: keepWrite.ok,
      removeRejected: !removeFailed.ok,
      diskKept: disk.get(deleteFailKey)?.value === keepDraft,
      readStillOld: readKeep.ok && readKeep.value === keepDraft,
    }
    const removeRetry = await settle(serialSvc.removeSlideCache(deleteFailKey))
    const deleteFailureRecovery = { resolved: removeRetry.ok, diskGone: !disk.has(deleteFailKey) }

    const legacyDeleteKey = deckKey('legacy-delete')
    localStorage.setItem(legacyDeleteKey, keepDraft)
    const deleteSvc = await freshService('delete-legacy')
    const legacyRemove = await settle(deleteSvc.removeSlideCache(legacyDeleteKey))
    const legacyDelete = {
      resolved: legacyRemove.ok,
      localStorageGone: localStorage.getItem(legacyDeleteKey) === null,
      diskAbsent: !disk.has(legacyDeleteKey),
    }
    const deletes = {
      desktop: desktopDelete,
      idempotent: deleteIdempotent,
      failure: deleteFailure,
      failureRecovery: deleteFailureRecovery,
      legacy: legacyDelete,
    }

    const metadataConsistent = [...disk].every(([key, entry]) =>
      entry.metadata?.key === key
      && typeof entry.metadata.version === 'number'
      && typeof entry.metadata.bytes === 'number'
      && typeof entry.metadata.updatedAt === 'number')
    return { exportsOk, large, migration, failures, serial, deletes, metadataConsistent }
  })

  assert.equal(results.exportsOk, true)
  assert.deepEqual(results.large, {
    localStorageFull: true,
    writeResolved: true,
    storedAfterWrite: true,
    metaAfterWrite: {
      key: 'lightr.office.slideDraft.v2.cache-big',
      kind: 'deck',
      version: 1,
      bytesOver5mb: true,
      charsOver5mb: true,
      imageCount: 1,
    },
    localStorageClearedOnWrite: true,
    fillerPreserved: true,
    restoredAfterReopen: true,
    metadataStableAfterReopen: true,
    localStorageUntouchedAfterReopen: true,
  })
  assert.deepEqual(results.migration, {
    deck: {
      returned: true,
      localStorageRemoved: true,
      diskStored: true,
      kind: 'deck',
      agentLegacyUntouched: true,
    },
    agent: {
      returned: true,
      localStorageRemoved: true,
      diskStored: true,
      kind: 'agent',
    },
  })
  assert.deepEqual(results.failures.legacyReadFailure, {
    rejected: true,
    message: '模拟磁盘写入失败',
    localStorageKept: true,
    diskAbsent: true,
  })
  assert.deepEqual(results.failures.legacyRecovery, {
    returned: true,
    diskStored: true,
    localStorageRemoved: true,
  })
  assert.deepEqual(results.failures.desktopWriteFailure, {
    rejected: true,
    message: '模拟磁盘写入失败',
    oldDiskKept: true,
    metadataKept: true,
    localStorageNotUsed: true,
  })
  assert.deepEqual(results.failures.desktopReadAfterWriteFailure, { returnedOld: true })
  assert.deepEqual(results.failures.desktopReadFailure, {
    rejected: true,
    message: '模拟磁盘读取失败',
    diskKept: true,
  })
  assert.deepEqual(results.failures.desktopReadRecovery, { returnedOld: true })
  assert.deepEqual(results.failures.directWriteFailure, {
    rejected: true,
    message: '模拟磁盘写入失败',
    localStorageKept: true,
    diskAbsent: true,
  })
  assert.deepEqual(results.failures.directRecovery, {
    returnedOld: true,
    diskStored: true,
    localStorageRemoved: true,
  })
  assert.equal(results.failures.invalidLegacy.rejected, true)
  assert.match(results.failures.invalidLegacy.message, /无法迁移旧的幻灯片草稿/)
  assert.equal(results.failures.invalidLegacy.localStorageKept, true)
  assert.equal(results.failures.invalidLegacy.diskAbsent, true)
  assert.deepEqual(results.serial, {
    writesOk: true,
    order: ['{"v":1}', '{"v":2}', '{"v":3}'],
    maxInFlight: 1,
    overlaps: 0,
    queuedRead: '{"v":3}',
    diskValue: '{"v":3}',
    metadataVersion: 3,
    flushAfterAwait: {
      waited: true,
      diskValue: '{"v":"flush"}',
      metadataVersion: 4,
      inFlight: 0,
    },
    flushFailure: {
      writeRejected: true,
      flushRejected: true,
      sameError: true,
      diskKeptPrevious: true,
      metadataVersionKept: true,
    },
  })
  assert.deepEqual(results.deletes, {
    desktop: { resolved: true, diskGone: true, localStorageGone: true, readNull: true },
    idempotent: true,
    failure: { writeOk: true, removeRejected: true, diskKept: true, readStillOld: true },
    failureRecovery: { resolved: true, diskGone: true },
    legacy: { resolved: true, localStorageGone: true, diskAbsent: true },
  })
  assert.equal(results.metadataConsistent, true)
} finally {
  await browser.close()
}
