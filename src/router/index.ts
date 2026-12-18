import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/git-diff',
      component: () => import('../views/coding/components/GitDiffWindow.vue'),
    },
    {
      path: '/',
      name: 'home',
      redirect: '/coding',
    },
    // 独立文档创作窗口：不挂 WorkspaceShell，直接渲染 Office 工作区。
    // 与 /office 共用同一个 SFC；桌面端由 openOfficeWindow() 创建独立窗口，
    // 浏览器 dev / 页内回退走 /office。
    {
      path: '/office-window',
      name: 'office-window',
      component: () => import('../views/office/OfficeWorkspaceView.vue').then((m) => m.default),
    },
    {
      path: '/office',
      name: 'office',
      component: () => import('../views/office/OfficeWorkspaceView.vue').then((m) => m.default),
    },
    // 独立设置窗口：不挂 WorkspaceShell，只渲染设置页（design §3）。
    // 与 /settings 共用同一个 SFC，由路由 name 区分「关闭窗口」与「返回上一页」。
    {
      path: '/settings-window',
      name: 'settings-window',
      component: () => import('../views/settings/SettingsView.vue').then((m) => m.default),
    },
    // 应用级页面不挂载编码侧栏和会话监听。
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/settings/SettingsView.vue'),
    },
    {
      path: '/agents', name: 'agent',
      redirect: { name: 'settings', query: { section: 'agent' } },
    },
    {
      path: '/tools', name: 'tools',
      component: () => import('../views/ToolsView.vue'),
    },
    {
      path: '/image', name: 'image',
      component: () => import('../views/image/ImageView.vue').then((m) => m.default),
    },
    {
      path: '/image-window', name: 'image-window',
      component: () => import('../views/image/ImageView.vue').then((m) => m.default),
    },
    {
      path: '/todo',
      component: () => import('../layouts/WorkspaceShell.vue'),
      children: [{ path: '', name: 'todo', component: () => import('../views/todo/WorklogView.vue') }],
    },
    // /tasks = 项目选择页；具体项目的看板走 /tasks/:projectId（'all' = 全部项目）。
    // 二者都挂在 WorkspaceShell 下，保留左侧菜单（与 /automations 一致）。
    {
      path: '/tasks',
      component: () => import('../layouts/WorkspaceShell.vue'),
      children: [
        {
          path: '',
          name: 'tasks',
          component: () => import('../views/tasks/ProjectPickerView.vue'),
        },
        {
          path: ':projectId',
          name: 'task-board',
          component: () => import('../views/tasks/TasksView.vue'),
          props: true,
        },
      ],
    },
    // 自动化页挂在 WorkspaceShell 下：保留左侧菜单（设计图要求）
    {
      path: '/automations',
      component: () => import('../layouts/WorkspaceShell.vue'),
      children: [
        {
          path: '',
          name: 'automations',
          component: () => import('../views/automations/AutomationsView.vue'),
        },
      ],
    },
    // 独立窗口复用知识库自己的拖拽区和窗口三键，不挂编码侧栏。
    {
      path: '/knowledge-window',
      name: 'knowledge-window',
      component: () => import('../views/knowledge/KnowledgeView.vue').then((m) => m.default),
    },
    {
      path: '/knowledge',
      component: () => import('../layouts/WorkspaceShell.vue'),
      children: [{ path: '', name: 'knowledge', component: () => import('../views/knowledge/KnowledgeView.vue') }],
    },
    {
      path: '/coding',
      name: 'coding',
      // 直接缓存工作区，避免嵌套 RouterView 在路由变化时卸载编辑器。
      component: () => import('../views/coding/CodingWorkspace.vue').then((m) => m.default),
    },
  ],
})

export default router
