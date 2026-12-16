<script setup lang="ts">
// 终端 chunk（xterm）加载中的占位：与右栏同底色，避免切页签时闪白。
import { LoaderCircle } from 'lucide-vue-next'
</script>

<template>
  <div class="flex h-full w-full items-center justify-center gap-2 bg-white text-body-sm text-neutral-500">
    <LoaderCircle class="h-4 w-4 animate-spin text-blue-500" />
    加载终端…
  </div>
</template>
