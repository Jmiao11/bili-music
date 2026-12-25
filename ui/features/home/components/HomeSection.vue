<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";

/** 首页一个分区的标题行：标题可以点进完整列表，右侧放工具。 */
defineProps<{ title: string; note?: string; openLabel?: string; onOpen?: () => void; openRef?: (node: HTMLButtonElement | null) => void }>();
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
  <section class="home-section">
    <header class="home-section-head">
      <h2 class="ds-section">
        <DsButton v-if="onOpen" v-sync :button-ref="openRef" variant="quiet" class="home-section-open" :aria-label="openLabel" @click="onOpen">{{ title }}<Icon name="chevronRight" :size="16" /></DsButton>
        <template v-else>{{ title }}</template>
      </h2>
      <small v-if="note" class="home-section-note ds-caption" :title="note">{{ note }}</small>
      <div class="home-section-tools"><slot name="tools" /></div>
    </header>
    <slot />
  </section>
</template>
