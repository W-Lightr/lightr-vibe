// Run with pnpm dev and node tests/officeRecoveryBrowser.mjs [port].
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  await page.locator('[data-drag-region]').first().waitFor()
  const results = await page.evaluate(async () => {
    const { useOfficeAgent } = await import('/src/composables/useOfficeAgent.ts')
    const { acpService } = await import('/src/services/acpService.ts')
    const { dispatchUpdate } = await import('/src/services/acpEvents.ts')
    const { createApp } = await import(performance.getEntriesByType('resource').find(e => e.name.includes('/vue.js?')).name)
    const results = []
    for (const mode of ['doc', 'sheet', 'slide']) {
      const calls = []
      let created = 0
      let loaded = 0
      let live = true
      const chunk = (connId, sessionId, text) => dispatchUpdate({
        connId, sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      })
      Object.assign(acpService, {
        status: async () => ({ status: live ? 'ready' : 'dead' }),
        sessionNew: async () => ({ sessionId: 'new-' + ++created }),
        sessionLoad: async (conn, sessionId) => {
          chunk(conn, sessionId, '重放历史')
          if (++loaded > 1) throw Error('session not found')
          return { sessionId }
        },
        prompt: async (conn, sessionId, text) => {
          calls.push({ conn, sessionId, text })
          chunk(conn, sessionId, '已分析第一章')
          if (calls.length <= 3) throw Error('acp:-32603 Server error (524)')
        },
      })
      let agent
      const app = createApp({
        setup() {
          agent = useOfficeAgent('office-' + mode + '-test', mode)
          return () => null
        },
      })
      app.mount(document.createElement('div'))
      await agent.loadEngines()
      agent.override.value = 'lightr_agent'
      await agent.send('读项目生成详细设计' + mode, mode === 'slide' ? null : undefined)
      const retry = agent.canContinue.value
      const first = agent.messages.value.at(-1)
      await agent.send('继续')
      live = false
      await agent.send('继续执行')
      await agent.send('继续')
      const recovered = agent.messages.value.at(-1)
      agent.override.value = 'open_code'
      await agent.send('继续')
      agent.override.value = 'lightr_agent'
      await agent.send('引用任务', undefined, [{ key: 'missing/source', label: '失效引用' }])
      const isolated = !agent.canContinue.value
      await agent.send('继续')
      results.push({ mode, calls, loaded, retry, first, recovered, isolated })
      app.unmount()
    }
    return results
  })
  for (const { mode, calls, loaded, retry, first, recovered, isolated } of results) {
    assert.equal(calls.length, 6)
    assert(retry && isolated)
    assert.match(first.error, /524/)
    assert.equal(first.content, '已分析第一章')
    assert.equal(calls[0].conn, calls[1].conn)
    assert.equal(calls[0].sessionId, calls[1].sessionId)
    assert.notEqual(calls[1].conn, calls[2].conn)
    assert.equal(calls[1].sessionId, calls[2].sessionId)
    assert.equal(loaded, 2)
    assert.notEqual(calls[2].sessionId, calls[3].sessionId)
    assert(calls[3].text.includes('读项目生成详细设计' + mode))
    assert.match(calls[3].text, /已分析第一章/)
    assert.equal(recovered.content, '已分析第一章')
    for (const call of calls.slice(4)) assert.doesNotMatch(call.text, /读项目生成详细设计|引用任务|已分析第一章/)
  }

  // Use a desktop bridge stub in a fresh browser tab to exercise the actual retry button.
  const panel = await browser.newPage()
  panel.setDefaultTimeout(12000)
  await panel.goto(page.url())
  await panel.locator('[data-drag-region]').first().waitFor()
  await panel.evaluate(async () => {
    const { acpService } = await import('/src/services/acpService.ts')
    const { dispatchUpdate } = await import('/src/services/acpEvents.ts')
    window.turns = []
    Object.assign(acpService, {
      connect: async () => ({}),
      sessionNew: async () => ({ sessionId: 's1' }),
      status: async () => ({ status: 'ready' }),
      prompt: async (connId, sessionId, text) => {
        window.turns.push(text)
        if (window.turns.length === 1) throw Error('Server error (524)')
        dispatchUpdate({ connId, sessionId, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已续写' },
        } })
      },
    })
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      metadata: { currentWindow: { label: 'office-window' } },
      invoke: async command => {
        if (command === 'office_doc_active') return { docId: 'test' }
        if (command === 'engine_default_get') return 'lightr_agent'
        if (command === 'acp_list_agents') return [
          { agentType: 'lightr_agent', name: 'Lightr Agent', enabled: true, available: true },
        ]
        return null
      },
    }
  })
  await panel.keyboard.press('Control+n')
  const input = panel.getByPlaceholder(/描述修改/)
  await input.fill('编写测试设计文档')
  await input.press('Enter')
  const retryButton = panel.getByRole('button', { name: '继续执行' })
  await retryButton.waitFor()
  await input.fill('尚未发送的下一项需求')
  await retryButton.click()
  await panel.getByText('已续写', { exact: true }).waitFor()
  assert.equal(await input.inputValue(), '尚未发送的下一项需求')
  const turns = await panel.evaluate(() => window.turns)
  assert.equal(turns.length, 2)
  assert.match(turns[1], /编写测试设计文档/)
  assert.doesNotMatch(turns[1], /尚未发送/)
} finally {
  await browser.close()
}
