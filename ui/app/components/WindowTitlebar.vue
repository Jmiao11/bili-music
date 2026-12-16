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
}>();

const pausePointer = () => props.callbacks?.pausePill("pointer", true);
const resumePointer = () => props.callbacks?.pausePill("pointer", false);
const pauseFocus = () => props.callbacks?.pausePill("focus", true);
const resumeFocus = () => props.callbacks?.pausePill("focus", false);
const textWidth = () => (2 + Array.from(props.model.pillText).reduce((width, character) => width + (/^[\x00-\x7f]$/.test(character) ? .63 : 1), 0)) + "em";
</script>
<template>
<header class="window-titlebar" :class="{ 'window-titlebar--discover': model.ready }" aria-label="窗体标题栏">
      <div class="window-titlebar-brand" :data-pill-kind="model.pill?.kind"
        :onMouseenter="model.ready ? pausePointer : undefined" :onMouseleave="model.ready ? resumePointer : undefined"
        :onFocusin="model.ready ? pauseFocus : undefined" :onFocusout="model.ready ? resumeFocus : undefined">
        <span class="window-titlebar-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M3 9h2v6H3zm4-4h2v14H7zm4-3h2v20h-2zm4 4h2v12h-2zm4 3h2v6h-2z" /></svg>
        </span>
        <span class="window-titlebar-name">Bili Music</span>
        <div v-if="model.ready" class="titlebar-status-slot" :class="{ 'titlebar-status-slot--active': Boolean(model.pill?.text) }"
          :style="{ '--titlebar-status-width': textWidth() }">
          <p class="titlebar-pill-message" :class="{'is-error': model.pill?.kind === 'warning'}" role="status">
            <span v-if="model.pillText" :key="model.pillText" :aria-hidden="!model.pill">{{ model.pillText }}</span>
          </p>
        </div>
        <button v-if="model.ready && model.pill?.action" type="button" class="titlebar-status-action" :aria-label="model.pill.text" @click="callbacks?.activatePill()"></button>
      </div>
      <div class="window-titlebar-spacer"></div>
      <p id="status" class="player-status titlebar-status" :class="{'is-error': error}" :hidden="model.ready" role="status">{{ status }}</p>
      <div class="window-titlebar-trailing">
        <HeaderSearchPopover v-if="model.ready && !immersive && callbacks" :model="model" :history="history" :hot="hot" :library="library" :callbacks="callbacks" />
        <div class="window-utility-controls">
          <button v-if="model.ready" class="window-control-button window-discover-maximize" type="button" :aria-label="maximized ? '还原' : '最大化'" @click="callbacks?.maximize()">
            <Icon name="external" :size="14" />
          </button>
          <button v-if="model.ready && !immersive" class="window-control-button" type="button" aria-label="切换侧边栏" @click="callbacks?.sidebar()">
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm1 2v10h5V5zm7 0v10h5V5z" /></svg>
          </button>
          <button id="mini-player-button" class="window-control-button" type="button" aria-label="迷你播放器" title="迷你播放器">
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3.5h11v7h-4v1.2h2v1.3h-7v-1.3h2V10.5h-4Zm1.5 1.3v4.4h7V4.8Z" /></svg>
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
