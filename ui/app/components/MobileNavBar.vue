<script setup lang="ts">
import DsButton from "../../shared/DsButton.vue";
import type { MobilePresentation } from "../mobile-nav.ts";
import Icon from "./Icon.vue";

/** 逐层页面顶部的返回栏：左边回上一页，标题滚走以后在中间补上。 */
defineProps<{ nav: MobilePresentation; onBack: () => void }>();
</script>
<template>
  <header class="mobile-nav" :class="{ 'is-shown': nav.depth > 1, 'is-stuck': nav.stuck }" :inert="nav.depth < 2">
    <DsButton variant="quiet" class="mobile-back" :aria-label="`返回${nav.parent}`" @click="onBack"><Icon name="chevronLeft" :size="24" /><span :key="nav.parent">{{ nav.parent }}</span></DsButton>
    <strong class="ds-title-sm" :aria-hidden="!nav.stuck">{{ nav.title }}</strong>
  </header>
</template>
