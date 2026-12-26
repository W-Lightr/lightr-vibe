// Run after pnpm dev. Exercise the actual conversation, controls, layouts and recovery with deterministic completions.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'

const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage()
  page.on('pageerror', error => console.error(error))
  await page.route('**/office', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('http://localhost:' + (process.argv[2] || '1420') + '/office')
  const result = await page.evaluate(async () => {
    const base = '/src/views/office/components/'
    const { useSlideCreation } = await import(base + 'useSlideCreation.ts')
    const { default: Card } = await import(base + 'SlideCreationCard.vue')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const { createApp, h, ref, nextTick } = await import(performance.getEntriesByType('resource').find(r => r.name.includes('/deps/vue.js')).name)
    const replies = [
      { question: '给谁看？' },
      { topic: '能源', pages: [
        { kind: 'cover', title: '能源', subtitle: '报告' },
        { kind: 'content', title: '要点', points: ['发电', '用电'] },
        { kind: 'closing', title: '结论', subtitle: '降低能耗' },
      ] },
      { pages: [{ reuse: 1 }, { reuse: 3 }, { reuse: 2 }] },
      { layout: 'process' },
      { layout: 'process' },
    ]
    lightrAgentService.complete = async () => ({ text: JSON.stringify(replies.shift()) })
    const committed = []
    let fail = true
    const commit = async (slide, i) => {
      if (i === 1 && fail) {
        fail = false
        throw new Error('模拟中断')
      }
      if (i !== committed.length) throw new Error('重复提交')
      committed.push(slide)
    }
    let api
    const host = document.body.appendChild(document.createElement('div'))
    function mount() {
      const app = createApp({
        setup() {
          api = useSlideCreation('browser-test', ref([]), commit)
          return () => h(Card, {
            spec: api.live.value ?? api.state.spec, stage: api.state.stage,
            busy: api.busy.value, progress: api.state.progress, note: api.state.note,
            samples: api.samples.value, error: api.error.value, onAction: api.action,
          })
        },
      })
      app.mount(host)
      return app
    }
    let app = mount()
    const ask = text => api.submit(text, [], false)
    const check = condition => {
      if (!condition) throw new Error(JSON.stringify([api.state.stage, api.error.value, host.innerText]))
    }
    await ask('做一份演示')
    check(api.state.stage === 'conversation' && api.state.transcript.at(-1).content === '给谁看？')
    await ask('给学生看')
    check(api.state.spec?.pages.length === 3)
    const initial = api.state.spec.pages[2].pageId
    await ask('把结论提前')
    check(api.state.spec.pages[1].pageId === initial)
    await ask('确认大纲')
    await nextTick()
    check(host.querySelector('[data-slide-stage="template"]') && host.querySelectorAll('svg[viewBox="0 0 960 540"]').length > 0)
    await ask('你推荐哪个？')
    check(api.state.stage === 'template')
    await ask('不要联网配图')
    check(!api.state.searchImages)
    await ask('选第二个')
    check(api.state.stage === 'preview')
    await api.action('preview')
    await nextTick()
    check(!api.error.value && api.samples.value.length === 3 && committed.length === 0)
    await api.action('generate')
    check(api.state.stage === 'paused' && committed.length === 1)
    app.unmount()
    app = mount()
    check(api.state.progress === 1 && api.state.stage === 'paused')
    await api.action('resume')
    check(api.state.stage === 'done')
    check(!await api.submit('精简当前页', [], true))
    await api.action('restart')
    replies.push({ pages: [{ kind: 'cover', title: '测试', subtitle: '暂停' }, { kind: 'closing', title: '完成', subtitle: '结束' }] })
    const titles = committed.map(slide => slide.title)
    committed.length = 0
    await ask('制作一份暂停测试演示')
    await api.action('confirm')
    await ask('极简白')
    const generating = api.action('generate')
    await new Promise(resolve => setTimeout(resolve, 10))
    await api.action('pause')
    await generating
    check(api.state.stage === 'paused' && committed.length === 1)
    await api.action('resume')
    check(api.state.stage === 'done' && committed.length === 2)
    app.unmount()
    return titles
  })
  assert.deepEqual(result, ['能源', '结论', '要点'])
  // Exercise the real panel input and click handlers with a mocked desktop model.
  await page.evaluate(async () => {
    const { default: Editor } = await import('/src/views/office/components/SlideEditor.vue')
    const { engineService } = await import('/src/services/engineService.ts')
    const { lightrAgentService } = await import('/src/services/lightrAgentService.ts')
    const dependency = name => performance.getEntriesByType('resource').find(r => r.name.includes('/deps/' + name + '.js')).name
    const { createApp, h } = await import(dependency('vue'))
    const { createPinia } = await import(dependency('pinia'))
    const { NMessageProvider } = await import(dependency('naive-ui'))
    engineService.list = async () => [{ agentType: 'lightr_agent', name: 'Lightr', enabled: true, available: true }]
    engineService.defaultGet = async () => 'lightr_agent'
    lightrAgentService.complete = async () => ({ text: JSON.stringify({
      pages: [{ kind: 'cover', title: '产品发布', subtitle: '介绍' }, { kind: 'closing', title: '总结', subtitle: '结束' }],
    }) })
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args) => {
        if (command === 'slide_deck_update' && args.expectedSlides) {
          window.commits.push(args.slides.at(-1).title)
        }
        return null
      },
      transformCallback: () => 1,
    }
    window.commits = []
    createApp({
      render: () => h(NMessageProvider, null, {
        default: () => h(Editor, { active: true, docId: 'panel-test', title: '演示' }),
      }),
    }).use(createPinia()).mount(document.body.appendChild(document.createElement('div')))
  })
  page.setDefaultTimeout(6000)
  await page.locator('textarea[placeholder*="演示内容"]').fill('帮我制作一份产品发布演示')
  await page.locator('textarea[placeholder*="演示内容"]').press('Enter')
  await page.getByRole('button', { name: '确认大纲', exact: true }).click()
  await page.locator('[data-slide-stage="template"] .grid button').first().click()
  assert.deepEqual(await page.evaluate(() => window.commits), [])
  await page.getByRole('button', { name: '开始生成' }).click()
  await page.locator('[data-slide-stage="done"]').waitFor()
  assert.deepEqual(await page.evaluate(() => window.commits), ['产品发布', '总结'])
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('lightr.office.slideDraft.v2.panel-test')))
  assert.equal(draft.slides[0].elements[0].text, '产品发布')
  assert.equal(draft.generation.pageIds.length, 2)
  console.log('Slide creation browser checks passed')
} finally {
  await browser.close()
}
