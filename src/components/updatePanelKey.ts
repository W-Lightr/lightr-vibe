import type { InjectionKey, Ref } from 'vue'
import type UpdatePanel from './UpdatePanel.vue'

export const updatePanelKey: InjectionKey<Ref<InstanceType<typeof UpdatePanel> | null>> = Symbol('update-panel')
