<script setup lang="ts">
import { prepareTouchPage } from "../mobile-nav.ts";
import { computed } from "vue";
import DsButton from "../../shared/DsButton.vue";
import type { MobilePresentation } from "../mobile-nav.ts";
import Icon from "./Icon.vue";

/** 逐层页面顶部的返回栏：左边回上一页，标题滚走以后在中间补上。 */
const props = defineProps<{ nav: MobilePresentation; onBack: () => void }>();
// 返回栏退场时标题和文字随整栏淡出。
const label = computed<MobilePresentation>(previous => props.nav.depth > 1 ? props.nav : previous ?? props.nav);
</script>
<template>
  <header class="mobile-nav" :class="{ 'is-shown': nav.depth > 1, 'is-stuck': label.stuck }" :inert="nav.depth < 2">
    <DsButton variant="quiet" class="mobile-back" @pointerdown="prepareTouchPage" :aria-label="`返回${label.parent}`" @click="onBack"><Icon name="back" size="xl" /><span :key="label.parent">{{ label.parent }}</span></DsButton>
    <strong class="ds-title-sm" :aria-hidden="!nav.stuck">{{ label.title }}</strong>
  </header>
</template>
