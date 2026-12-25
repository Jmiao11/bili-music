<script setup lang="ts">
import Icon from "./Icon.vue";
import HeaderSearchPopover from "../../features/search/components/HeaderSearchPopover.vue";
import type { ApplicationSnapshot } from "../../store/application-store.ts";
import type { headerCallbacks } from "../header-discovery.ts";

const props = defineProps<{
  maximized: boolean | null; status: string; error: boolean;
  model: ApplicationSnapshot["header"];
  history: ApplicationSnapshot["search"]["history"];
  library: ApplicationSnapshot["library"];
  hot: ApplicationSnapshot["home"]["ranking"];
  callbacks: typeof headerCallbacks | null;
  immersive: boolean;
  currentView: string;
  /** 手机上即时搜索放在搜索页里。 */
  mobile?: boolean;
}>();

const pausePointer = () => props.callbacks?.pausePill("pointer", true);
const resumePointer = () => props.callbacks?.pausePill("pointer", false);
const pauseFocus = () => props.callbacks?.pausePill("focus", true);
const resumeFocus = () => props.callbacks?.pausePill("focus", false);
const textWidth = () => {
  const chars = Array.from(props.model.pillText).reduce((width, character) => width + (/^[\x00-\x7f]$/.test(character) ? .62 : 1), 0);
  const extras = 3.2 + (props.model.pill?.action ? 3.8 : 0);
  return (chars + extras) + "em";
};
</script>
<template>
<header class="window-titlebar" :class="{ 'window-titlebar--discover': model.ready }" aria-label="窗体标题栏">
      <div class="window-titlebar-brand"
        :class="{ 'is-active': Boolean(model.pill?.text), 'is-actionable': Boolean(model.pill?.action) }"
        :data-pill-kind="model.pill?.kind"
        :onMouseenter="model.ready ? pausePointer : undefined" :onMouseleave="model.ready ? resumePointer : undefined"
        :onFocusin="model.ready ? pauseFocus : undefined" :onFocusout="model.ready ? resumeFocus : undefined">
        <div v-if="model.ready" class="titlebar-status-slot" :class="{ 'titlebar-status-slot--active': Boolean(model.pill?.text) }"
          :style="{ '--titlebar-status-width': textWidth() }">
          <span v-if="model.pill" class="titlebar-island-icon" :data-kind="model.pill.kind" aria-hidden="true">
            <Icon v-if="model.pill.kind === 'loading'" name="loader" :size="13" />
            <Icon v-else-if="model.pill.kind === 'warning'" name="alertCircle" :size="13" />
            <Icon v-else-if="model.pill.kind === 'resume'" name="play" :size="11" />
            <Icon v-else name="checkCircle" :size="13" />
          </span>
          <p class="titlebar-pill-message" :class="{'is-error': model.pill?.kind === 'warning'}" role="status">
            <span v-if="model.pillText" :key="model.pillText" :aria-hidden="!model.pill">{{ model.pillText }}</span>
          </p>
          <span v-if="model.pill?.action" class="titlebar-island-cta" aria-hidden="true">{{ model.pill.action === "resume" ? "继续" : "重试" }}</span>
        </div>
        <button v-if="model.ready && model.pill?.action" type="button" class="titlebar-status-action" :aria-label="model.pill.text" @click="callbacks?.activatePill()"></button>
      </div>
      <div class="window-titlebar-spacer"></div>
      <p id="status" class="player-status titlebar-status" :class="{'is-error': error}" :hidden="model.ready" role="status">{{ status }}</p>
      <div class="window-titlebar-trailing">
        <HeaderSearchPopover v-if="model.ready && !immersive && !mobile && callbacks" :hidden="currentView === 'search'" :model="model" :history="history" :hot="hot" :library="library" :callbacks="callbacks" />
        <div class="window-utility-controls">
          <button v-if="model.ready" class="window-control-button window-discover-maximize" type="button" :aria-label="maximized ? '还原' : '最大化'" @click="callbacks?.maximize()">
            <Icon name="external" :size="14" />
          </button>
          <button id="mini-player-button" class="window-control-button" type="button" aria-label="迷你播放器" title="迷你播放器">
            <Icon name="pictureInPicture" :size="14" />
          </button>
          <div class="window-controls" aria-label="窗口控制">
            <button id="window-minimize-button" class="window-control-button" type="button" aria-label="最小化" title="最小化">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10v1.4H3Z" /></svg>
            </button>
            <button id="window-maximize-button" class="window-control-button" type="button" :aria-label="maximized ? '还原' : '最大化'" :title="maximized ? '还原' : '最大化'">
              <svg class="window-icon-maximize" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4h8v8H4Zm1.4 1.4v5.2h5.2V5.4Z" /></svg>
              <svg class="window-icon-restore" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5h7v7H11v-5H5.5Zm-2 3h7v6h-7Zm1.4 1.4v3.2h4.2V7.9Z" /></svg>
            </button>
            <button id="window-close-button" class="window-control-button window-control-close" type="button" aria-label="关闭" title="关闭">
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.2 3.2 3.8 3.8 3.8-3.8 1 1L9 8l3.8 3.8-1 1L8 9 4.2 12.8l-1-1L7 8 3.2 4.2Z" /></svg>
            </button>
          </div>
        </div>
      </div>
    </header>
</template>
