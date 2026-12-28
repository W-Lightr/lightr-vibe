// 在 pnpm dev 启动后运行 node tests/officeAiPanelBrowser.mjs [port]。
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.route('**/office', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><div id="app"></div>',
  }))
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  await page.evaluate(async () => {
    await import('/src/assets/main.css')
    const { default: Panel } = await import('/src/views/office/components/OfficeAiPanel.vue')
    const dep = name => performance.getEntriesByType('resource')
      .find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(dep('vue'))
    const { createPinia } = await import(dep('pinia'))
    const { NMessageProvider } = await import(dep('naive-ui'))
    const app = createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h('div', { style: 'display:flex;height:480px' },
          ['doc', 'sheet', 'slide'].map(mode => h(Panel, { resourceId: mode, mode, active: true }))),
      }),
    })
    // 测试用的流式消息直接写入面板的响应式列表，无需桌面进程或模型凭据。
    app.mixin({
      mounted() {
        if (this.$.type === Panel && this.$props.mode === 'doc') {
          const state = this.$.setupState
          state.status = 'generating'
          state.messages.push({
            id: 'reply', role: 'assistant', status: 'streaming', tools: [],
            content: '流式消息\n\n'.repeat(60), sources: ['历史引用'],
          })
          window.appendChunk = () => { state.messages[0].content += '新增段落\n\n'.repeat(8) }
        }
      },
    })
    app.use(createPinia())
    app.mount('#app')
  })
  assert.equal(await page.locator('aside textarea').count(), 3)
  assert.equal(await page.getByRole('button', { name: /引用知识库/ }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '仿写', exact: true }).count(), 1)
  await page.getByText(/历史引用/).waitFor()
  const list = page.locator('aside').first().locator('div.overflow-y-auto').first()
  const jump = page.getByRole('button', { name: '回到最新消息' })
  const distance = () => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  const append = () => page.evaluate(async () => {
    window.appendChunk()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await append()
  assert.ok(await distance() <= 2)
  for (const manual of [true, false]) {
    await list.evaluate(el => { el.scrollTop -= 40 })
    await jump.waitFor()
    const top = await list.evaluate(el => el.scrollTop)
    await append()
    assert.equal(await list.evaluate(el => el.scrollTop), top)
    assert.ok(await distance() > 40)
    if (manual) await list.evaluate(el => { el.scrollTop = el.scrollHeight })
    else await jump.click()
    await jump.waitFor({ state: 'hidden' })
    await append()
    assert.ok(await distance() <= 2)
  }
} finally {
  await browser.close()
}
