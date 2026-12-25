<script setup lang="ts">
import DsHit from "../../shared/DsHit.vue";
import type { MobileTab } from "../mobile-nav.ts";
import Icon from "./Icon.vue";

/** 手机底部四格。 */
defineProps<{ tab: MobileTab; onTab: (tab: MobileTab) => void }>();
const tabs = [
  { id: "home", label: "首页", icon: "navHome" },
  { id: "search", label: "搜索", icon: "navSearch" },
  { id: "library", label: "资料库", icon: "navLibrary" },
  { id: "me", label: "我的", icon: "navMe" },
] as const;
</script>
<template>
  <nav class="mobile-tabs" aria-label="主要区域">
    <span v-for="item in tabs" :key="item.id" class="mobile-tab" :class="{ 'is-active': tab === item.id }">
      <Icon :name="item.icon" :active="tab === item.id" size="xl" /><span class="ds-micro" aria-hidden="true">{{ item.label }}</span>
      <DsHit :label="item.label" :current="tab === item.id" :data-tab="item.id" @click="onTab(item.id)" />
    </span>
  </nav>
</template>
