<script setup lang="ts">
// 生成演示前的问题卡：先让 AI 分析用户请求，再按内容动态生成 2–4 个取舍问题。
// GenOffice 用 ask_clarification 让模型提问；这里由 slideClarify.ts 预先生成问题。
import { computed, ref, watch } from 'vue'
import { LoaderCircle, Sparkles } from 'lucide-vue-next'
import { SLIDE_THEMES, type SlideTheme } from './slideTheme'
import type { SlideClarifyAnswer, SlideClarifyQuestion } from './slideClarify'

export interface SlideWizardResult {
  topic: string
  projectType: string
  audience: string
  focus: string[]
  theme: SlideTheme
  /** 是否自动从公共图库搜索配图（联网） */
  imageSearch: boolean
  /** AI 分析后确认的问答，原样带给规划 / Agent */
  clarifications: SlideClarifyAnswer[]
}

const props = defineProps<{
  topic: string
  questions: SlideClarifyQuestion[]
  loading?: boolean
}>()
const emit = defineEmits<{ submit: [result: SlideWizardResult]; cancel: [] }>()

/** 主题可编辑：首次对话无论发什么都先到这里确认/修正 */
const topicValue = ref(props.topic)
watch(
  () => props.topic,
  (next) => {
    topicValue.value = next
  },
)

const answers = ref<Record<string, string[]>>({})

function initAnswers(questions: SlideClarifyQuestion[]): void {
  const next: Record<string, string[]> = {}
  for (const question of questions) {
    next[question.id] = question.multiple ? [] : question.options[0] ? [question.options[0]] : []
  }
  answers.value = next
}

watch(
  () => props.questions,
  (questions) => initAnswers(questions ?? []),
  { immediate: true, deep: true },
)

const themeKey = ref(SLIDE_THEMES[0].key)
const imageSearch = ref(true)

function isSelected(question: SlideClarifyQuestion, option: string): boolean {
  return (answers.value[question.id] ?? []).includes(option)
}

function choose(question: SlideClarifyQuestion, option: string): void {
  if (question.multiple) {
    const current = new Set(answers.value[question.id] ?? [])
    if (current.has(option)) current.delete(option)
    else current.add(option)
    answers.value[question.id] = [...current]
    return
  }
  answers.value[question.id] = [option]
}

const ready = computed(() => !props.loading && props.questions.length > 0)

/** 从动态问题里找某类答案：先按 id，再按问题文字 */
function answerOf(...keys: string[]): string[] {
  for (const key of keys) {
    const value = answers.value[key]
    if (value && value.length > 0) return value
  }
  for (const question of props.questions) {
    if (keys.some((key) => question.question.includes(key))) {
      const value = answers.value[question.id]
      if (value && value.length > 0) return value
    }
  }
  return []
}

function submit(): void {
  if (!ready.value) return
  const theme = SLIDE_THEMES.find((item) => item.key === themeKey.value) ?? SLIDE_THEMES[0]
  const clarifications: SlideClarifyAnswer[] = props.questions
    .map((question) => ({
      id: question.id,
      question: question.question,
      answer: [...(answers.value[question.id] ?? [])],
    }))
    .filter((item) => item.answer.length > 0)

  const scenario = answerOf('scenario', '场景', '场合', '类型')
  const audience = answerOf('audience', '受众', '对象', '给谁')
  const focus = answerOf('focus', '重点', '内容', '关注')

  emit('submit', {
    topic: topicValue.value.trim() || props.topic,
    projectType: scenario[0] || '项目汇报',
    audience: audience[0] || '听众',
    focus: focus.length > 0 ? focus : ['目标与下一步'],
    theme,
    imageSearch: imageSearch.value,
    clarifications,
  })
}
</script>

<template>
  <div class="wizard">
    <div class="wizard-head">
      <span class="wizard-icon"><Sparkles class="h-3.5 w-3.5" /></span>
      <span class="wizard-title">开始之前，先确认几个关键信息</span>
    </div>
    <label class="wizard-topic-edit">
      <span>主题</span>
      <input
        v-model="topicValue"
        type="text"
        placeholder="这次演示的主题"
        @keydown.enter.prevent="submit"
      />
    </label>

    <div v-if="loading" class="wizard-loading">
      <LoaderCircle class="h-3.5 w-3.5 animate-spin" />
      AI 正在分析你的需求，准备问题…
    </div>

    <template v-else>
      <div v-for="question in questions" :key="question.id" class="wizard-q">
        <p>
          {{ question.question }}
          <span v-if="question.multiple" class="wizard-hint">（可多选）</span>
        </p>
        <div class="wizard-options">
          <button
            v-for="option in question.options"
            :key="option"
            class="wizard-chip"
            :class="{ active: isSelected(question, option) }"
            @click="choose(question, option)"
          >
            {{ option }}
          </button>
        </div>
      </div>
    </template>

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
      <button class="wizard-submit" :disabled="!ready" @click="submit">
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

.wizard-topic-edit {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0 2px;
  font-size: 11.5px;
  color: #8a8f99;
}

.wizard-topic-edit input {
  flex: 1;
  min-width: 0;
  height: 26px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 0 8px;
  font-size: 12px;
  color: #232528;
  outline: none;
}

.wizard-topic-edit input:focus {
  border-color: #185abd;
  box-shadow: 0 0 0 2px rgb(24 90 189 / 12%);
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
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 4px;
}

.theme-option {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  border: 1px solid #e3e6ea;
  border-radius: 6px;
  background: #fff;
  padding: 3px;
  font-size: 9.5px;
  line-height: 1.2;
  color: #4b5057;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.theme-option.active {
  border-color: #185abd;
  color: #185abd;
}

.theme-swatch {
  position: relative;
  display: block;
  width: 100%;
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

.wizard-loading {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding: 8px 4px;
  font-size: 11.5px;
  color: #8a8f99;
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

.wizard-submit:disabled {
  cursor: not-allowed;
  background: #a9c2e6;
}

.wizard-submit:disabled:hover {
  background: #a9c2e6;
}
</style>
