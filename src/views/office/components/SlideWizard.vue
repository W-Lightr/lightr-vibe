<script setup lang="ts">
// 生成演示前的问题卡：仿 GenOffice 的 ask_clarification（项目类型/对象/重点/风格）。
import { ref } from 'vue'
import { Sparkles } from 'lucide-vue-next'
import { SLIDE_THEMES, type SlideTheme } from './slideTheme'

export interface SlideWizardResult {
  topic: string
  projectType: string
  audience: string
  focus: string[]
  theme: SlideTheme
  /** 是否自动从公共图库搜索配图（联网） */
  imageSearch: boolean
}

const props = defineProps<{ topic: string }>()
const emit = defineEmits<{ submit: [result: SlideWizardResult]; cancel: [] }>()

const projectTypes = ['软件/互联网产品项目', '业务运营/增长', '市场/品牌活动', '其他']
const audiences = [
  '公司高层/董事会（重结果与决策）',
  '部门团队（重协作与执行）',
  '客户/合作伙伴（重价值与信任）',
]
const focusOptions = [
  '季度目标完成情况',
  '关键里程碑',
  '数据与增长',
  '风险与下季度计划',
]

const projectType = ref(projectTypes[0])
const audience = ref(audiences[0])
const focus = ref<string[]>([focusOptions[0], focusOptions[1]])
const themeKey = ref(SLIDE_THEMES[0].key)
const imageSearch = ref(true)

function toggleFocus(value: string): void {
  const index = focus.value.indexOf(value)
  if (index >= 0) focus.value.splice(index, 1)
  else focus.value.push(value)
}

function submit(): void {
  const theme = SLIDE_THEMES.find((item) => item.key === themeKey.value) ?? SLIDE_THEMES[0]
  emit('submit', {
    topic: props.topic,
    projectType: projectType.value,
    audience: audience.value,
    focus: focus.value.length > 0 ? [...focus.value] : [focusOptions[0]],
    theme,
    imageSearch: imageSearch.value,
  })
}
</script>

<template>
  <div class="wizard">
    <div class="wizard-head">
      <span class="wizard-icon"><Sparkles class="h-3.5 w-3.5" /></span>
      <span class="wizard-title">开始之前，先确认几个关键信息</span>
    </div>
    <p class="wizard-topic">“{{ topic }}”</p>

    <div class="wizard-q">
      <p>这次汇报的项目类型是什么？</p>
      <div class="wizard-options">
        <button
          v-for="option in projectTypes"
          :key="option"
          class="wizard-chip"
          :class="{ active: projectType === option }"
          @click="projectType = option"
        >
          {{ option }}
        </button>
      </div>
    </div>

    <div class="wizard-q">
      <p>汇报对象是谁？</p>
      <div class="wizard-options">
        <button
          v-for="option in audiences"
          :key="option"
          class="wizard-chip"
          :class="{ active: audience === option }"
          @click="audience = option"
        >
          {{ option }}
        </button>
      </div>
    </div>

    <div class="wizard-q">
      <p>本季度汇报的重点内容？<span class="wizard-hint">（可多选）</span></p>
      <div class="wizard-options">
        <button
          v-for="option in focusOptions"
          :key="option"
          class="wizard-chip"
          :class="{ active: focus.includes(option) }"
          @click="toggleFocus(option)"
        >
          {{ option }}
        </button>
      </div>
    </div>

    <div class="wizard-q">
      <p>希望什么风格？</p>
      <div class="theme-options">
        <button
          v-for="theme in SLIDE_THEMES"
          :key="theme.key"
          class="theme-option"
          :class="{ active: themeKey === theme.key }"
          @click="themeKey = theme.key"
        >
          <span class="theme-swatch" :style="{ background: theme.background }">
            <span class="theme-accent" :style="{ background: theme.accent }" />
          </span>
          {{ theme.name }}
        </button>
      </div>
    </div>

    <label class="wizard-check">
      <input v-model="imageSearch" type="checkbox" />
      <span>
        自动搜索配图
        <span class="wizard-hint">（联网 · 公共图库 · 自动署名）</span>
      </span>
    </label>

    <div class="wizard-actions">
      <button class="wizard-cancel" @click="emit('cancel')">先不用</button>
      <button class="wizard-submit" @click="submit">
        <Sparkles class="h-3.5 w-3.5" />
        开始生成
      </button>
    </div>
  </div>
</template>

<style scoped>
.wizard {
  border: 1px solid #e3e6ea;
  border-radius: 12px;
  background: #fff;
  padding: 10px;
  box-shadow: 0 6px 20px rgb(0 0 0 / 6%);
}

.wizard-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.wizard-icon {
  display: flex;
  height: 22px;
  width: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  background: #185abd;
  color: #fff;
}

.wizard-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #232528;
}

.wizard-topic {
  margin: 6px 0 10px;
  font-size: 11.5px;
  color: #8a8f99;
}

.wizard-q {
  margin-top: 8px;
}

.wizard-q p {
  margin: 0 0 5px;
  font-size: 11.5px;
  font-weight: 500;
  color: #3a3d42;
}

.wizard-hint {
  font-weight: 400;
  color: #9aa0a8;
}

.wizard-options {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.wizard-chip {
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 3px 6px;
  text-align: left;
  font-size: 11px;
  line-height: 1.35;
  color: #4b5057;
  cursor: pointer;
}

.wizard-chip:hover {
  border-color: #b9bec6;
}

.wizard-chip.active {
  border-color: #185abd;
  background: #eef4fd;
  color: #185abd;
}

.theme-options {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
}

.theme-option {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 3px 6px;
  font-size: 11px;
  color: #4b5057;
  cursor: pointer;
}

.theme-option.active {
  border-color: #185abd;
  color: #185abd;
}

.theme-swatch {
  position: relative;
  display: inline-block;
  width: 22px;
  height: 14px;
  border: 1px solid rgb(0 0 0 / 12%);
  border-radius: 3px;
}

.theme-accent {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 7px;
  height: 5px;
  border-radius: 1px;
}

.wizard-check {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 8px;
  font-size: 11.5px;
  color: #3a3d42;
  cursor: pointer;
}

.wizard-check input {
  width: 13px;
  height: 13px;
  margin: 1px 0 0;
  accent-color: #185abd;
  cursor: pointer;
}

.wizard-actions {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 10px;
}

.wizard-cancel {
  height: 28px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 0 10px;
  font-size: 12px;
  color: #4b5057;
  cursor: pointer;
}

.wizard-submit {
  display: inline-flex;
  height: 28px;
  align-items: center;
  gap: 4px;
  border-radius: 6px;
  background: #185abd;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
  cursor: pointer;
}

.wizard-submit:hover {
  background: #124a9e;
}
</style>
