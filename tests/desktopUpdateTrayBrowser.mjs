// node tests/desktopUpdateTrayBrowser.mjs <Vite port>. No native exit, downloads or external requests.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  const origin = 'http://localhost:' + (process.argv[2] || '1420')
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin + '/test') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    return url.startsWith(origin + '/') ? route.continue() : route.abort()
  })
  await page.goto(origin + '/test')
  await page.evaluate(async () => {
    const callbacks = []
    const listeners = new Map()
    const available = { phase: 'available', version: '9.2.0', manual: false, downloaded: 0 }
    window.events = (event, payload) => {
      for (const id of listeners.get(event) ?? []) callbacks[id]({ event, payload, id })
    }
    window.mode = 'ask'
    window.safe = true
    window.operations = []
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback: cb => callbacks.push(cb) - 1,
      invoke: async (cmd, args) => {
        if (cmd === 'plugin:event|listen') {
          const ids = listeners.get(args.event) ?? new Set()
          ids.add(args.handler)
          listeners.set(args.event, ids)
          return args.handler
        }
        if (cmd === 'plugin:event|unlisten') return listeners.get(args.event)?.delete(args.eventId)
        if (cmd === 'plugin:event|emit') return window.events(args.event, args.payload)
        if (cmd === 'plugin:window|get_all_windows') return ['main']
        if (cmd === 'update_check') return available
        if (cmd === 'update_download') {
          window.operations.push('download')
          return { ...available, phase: 'downloading', downloaded: 18, total: 100 }
        }
        if (cmd === 'close_settings') return { behavior: window.mode, trayAvailable: true }
        if (cmd === 'close_main') {
          window.operations.push(args)
          if (args.remember) {
            window.mode = args.behavior
            window.events('close-behavior-changed', window.mode)
          }
        }
        if (cmd === 'set_close_behavior') window.mode = args.behavior
      },
    }
    await import('/src/assets/main.css')
    const { default: Panel } = await import('/src/components/UpdatePanel.vue')
    const { default: TopBar } = await import('/src/views/coding/components/TopBar.vue')
    const { default: Dialog } = await import('/src/components/CloseMainDialog.vue')
    const { default: Appearance } = await import('/src/views/settings/components/AppearanceView.vue')
    const { updatePanelKey } = await import('/src/components/updatePanelKey.ts')
    const { listenForRestart } = await import('/src/services/updateService.ts')
    await listenForRestart('main', () => window.safe)
    const dep = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h, shallowRef, provide } = await import(dep('vue'))
    const { NMessageProvider } = await import(dep('naive-ui'))
    const { createPinia } = await import(dep('pinia'))
    createApp({
      setup() {
        const panel = shallowRef(null)
        provide(updatePanelKey, panel)
        return () => h(NMessageProvider, null, { default: () => [
          h(Panel, { startup: true, ref: panel }), h(TopBar), h(Dialog), h(Appearance),
        ] })
      },
    }).use(createPinia()).mount(document.body.appendChild(document.createElement('div')))
  })
  const click = label => page.getByText(label, { exact: true }).click()
  const close = (exit = false) => page.evaluate(exit => window.events('desktop-close-request', exit), exit)
  const calls = () => page.evaluate(() => window.operations)
  await click('稍后')
  await page.getByText('稍后').waitFor({ state: 'hidden' })
  await page.evaluate(() => window.events('update-status', { phase: 'available', version: '9.2.0' }))
  assert.equal(await page.getByText('稍后').isVisible(), false)
  await click('升级')
  assert.deepEqual(await calls(), [])
  await click('下载更新')
  const progress = page.locator('progress')
  await progress.waitFor()
  assert.equal(await progress.getAttribute('value'), '18')
  assert.deepEqual(await calls(), ['download'])
  await page.evaluate(() => window.events('update-status', { phase: 'downloading', downloaded: 4096 }))
  assert.equal(await progress.getAttribute('value'), null)
  await click('后台下载')
  await page.evaluate(() => window.events('update-status', { phase: 'latest' }))
  assert.equal(await page.getByText('下载中', { exact: true }).count(), 0)
  await close()
  await page.locator('[aria-label="取消关闭"]').click()
  await page.getByText('记住我的选择').waitFor({ state: 'hidden' })
  assert.deepEqual(await calls(), ['download'])
  await close()
  const dialog = page.locator('[aria-labelledby="close-title"]')
  await dialog.getByRole('checkbox').check()
  await dialog.getByText('最小化到托盘').click()
  await page.getByText('记住我的选择').waitFor({ state: 'hidden' })
  await close()
  assert.deepEqual((await calls()).slice(1), [{ behavior: 'tray', remember: true }, { behavior: 'tray', remember: false }])
  await page.evaluate(() => { window.safe = false })
  await close(true)
  await page.getByText(/请先保存各窗口/).waitFor()
  assert.equal((await calls()).length, 3)
  await page.evaluate(() => { window.safe = true })
  await close(true)
  await page.waitForFunction(() => window.operations.length === 4)
  assert.deepEqual((await calls())[3], { behavior: 'exit', remember: false })
  assert.equal(await page.evaluate(() => window.mode), 'tray')
  await click('每次询问')
  await page.waitForFunction(() => window.mode === 'ask')
  await close()
  await dialog.getByRole('checkbox').check()
  await dialog.getByText('退出软件').click()
  await page.waitForFunction(() => window.mode === 'exit' && !document.body.inert)
  await dialog.waitFor({ state: 'hidden' })
  await close()
  await page.waitForFunction(() => window.operations.length === 6)
  assert.deepEqual((await calls()).slice(4), [{ behavior: 'exit', remember: true }, { behavior: 'exit', remember: false }])
  await page.evaluate(() => window.events('update-status', { phase: 'available', version: '9.3.0', manual: true }))
  await page.getByText('前往 GitHub 下载并手动安装').waitFor()
  assert.equal(await page.getByText('下载更新', { exact: true }).count(), 0)
  assert.deepEqual(errors, [])
  console.log('Update defer, download, close preference, tray exit and unsaved veto passed')
} finally {
  await browser.close()
}
