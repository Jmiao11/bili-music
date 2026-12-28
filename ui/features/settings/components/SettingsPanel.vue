<script setup lang="ts">
import { shallowRef, watch } from "vue";
import { scheduleSettingsNotice } from "../settings-adapter.ts";
import { isTouch } from "../../../platform/viewport.ts";
import type { draftBindings } from "../../../platform/draft-ports.ts";
import type { HomeSnapshot } from "../../../store/app-state.ts";
import type { SettingsControls } from "../settings-controls.ts";
import type { DynamicBackgroundPresentation } from "../dynamic-background.ts";
import { settingsCategories as categories } from "../settings-categories.ts";
import type { SettingsCategory, SettingsSnapshot } from "../settings-state.ts";
import type { SettingsCallbacks } from "../root-settings.ts";
import type { AccountSnapshot } from "../../account/account-state.ts";
import Icon from "../../../app/components/Icon.vue";
import DsButton from "../../../shared/DsButton.vue";
import DsIconButton from "../../../shared/DsIconButton.vue";
import SettingsAppearanceSection from "./SettingsAppearanceSection.vue";
import SettingsPlaybackSection from "./SettingsPlaybackSection.vue";
import SettingsAiSection from "./SettingsAiSection.vue";
import SettingsShortcutsSection from "./SettingsShortcutsSection.vue";
import SettingsSyncSection from "./SettingsSyncSection.vue";
import SettingsDataSection from "./SettingsDataSection.vue";
import SettingsAboutSection from "./SettingsAboutSection.vue";

const props = defineProps<{
  draftBindings: typeof draftBindings;
  surfaceVisible?: boolean;
  appearanceStatus: SettingsSnapshot["view"]["notice"];
  purgeBusy: boolean;
  state: SettingsSnapshot;
  model: SettingsControls;
  callbacks: SettingsCallbacks;
  normalization: boolean;
  normalizationVersion: number;
  update: HomeSnapshot["update"];
  aiConfigured?: boolean;
  account?: AccountSnapshot;
  dynamic?: DynamicBackgroundPresentation;
  /** 平板里「我的」一直留在左边，右边是选中的分类。 */
  split?: boolean;
}>();

function currentCategory(): SettingsCategory {
  return props.state.session.activeCategory ?? "appearance";
}

// 例如选完壁纸后切到 AI 页，不能在另一份表单下面继续显示「背景已保存」。
const noticeCategory = shallowRef<SettingsCategory>();
const notice = shallowRef(props.appearanceStatus);
watch(() => props.appearanceStatus, (next, _, cleanup) => {
  notice.value = next;
  if (isTouch()) noticeCategory.value = currentCategory();
  if (next?.text && next.kind === "success") {
    cleanup(scheduleSettingsNotice(() => { notice.value = null; }, next.path));
  }
}, { flush: "sync", immediate: true });
function dismissError() {
  if (notice.value?.kind === "error") notice.value = null;
}
watch(currentCategory, dismissError, { flush: "sync" });

function currentMeta() {
  return categories.find(item => item.id === currentCategory()) ?? categories[0];
}

function isSurfaceVisible(): boolean {
  return props.surfaceVisible ?? props.state.session.panelOpen;
}

function onCategoryNavKey(event: KeyboardEvent): void {
  const step = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1
    : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1
    : event.key === "Home" ? -Infinity
    : event.key === "End" ? Infinity : 0;
  if (!step) return;
  const host = event.currentTarget as HTMLElement;
  const tabs = [...host.querySelectorAll<HTMLButtonElement>("[data-settings-category]")];
  const index = tabs.findIndex(tab => tab === event.target);
  if (index < 0 || !tabs.length) return;
  event.preventDefault();
  const nextIndex = step === -Infinity ? 0
    : step === Infinity ? tabs.length - 1
    : (index + step + tabs.length) % tabs.length;
  const target = tabs[nextIndex];
  const nextCategory = target.dataset.settingsCategory as SettingsCategory | undefined;
  target.focus();
  if (nextCategory) props.callbacks.selectCategory(nextCategory);
}
</script>
<template>
  <div class="settings-page" :class="{ 'is-mobile-detail': state.session.mobileDetailOpen, 'is-split': split }"
    v-on="notice?.kind === 'error' && notice.text ? { clickCapture: dismissError, inputCapture: dismissError, changeCapture: dismissError } : {}">
    <div v-if="$slots.mobile && (split || !state.session.mobileDetailOpen)" class="settings-me"><slot name="mobile" /></div>
    <header class="settings-page-head">
      <div class="settings-page-head-start">
        <DsIconButton
          id="close-settings-button"
          class="settings-back-button"
          icon="back"
          label="返回上一页"
          title="返回上一页 (Esc)"
          @click="callbacks.closeSettings()"
        />
        <div class="settings-page-title-block">
          <h1 id="settings-title" class="settings-page-title">设置</h1>
        </div>
      </div>
    </header>

    <div class="settings-layout">
      <nav
        class="settings-nav"
        role="tablist"
        aria-orientation="vertical"
        aria-label="设置分类"
        @keydown="onCategoryNavKey"
      >
        <button
          v-for="item in categories"
          :key="item.id"
          :id="`settings-tab-${item.id}`"
          type="button"
          role="tab"
          class="settings-nav-item"
          :class="{ 'is-active': currentCategory() === item.id }"
          :aria-selected="currentCategory() === item.id"
          :aria-controls="`settings-panel-${item.id}`"
          :tabindex="currentCategory() === item.id ? 0 : -1"
          :data-settings-category="item.id"
          @click="callbacks.selectCategory(item.id, true)"
        >
          <span class="settings-nav-icon" aria-hidden="true">
            <Icon :name="item.icon" :active="currentCategory() === item.id" />
          </span>
          <span class="settings-nav-copy">
            <span class="settings-nav-label ds-body">{{ item.label }}</span>
            <small class="settings-nav-sub ds-caption">{{ item.subtitle }}</small>
          </span>
          <span
            v-if="item.id === 'about' && update.version"
            class="settings-nav-dot is-accent"
            aria-label="发现新版本"
          ></span>
          <span
            v-else-if="item.id === 'sync' && state.sync.configured"
            class="settings-nav-dot"
            :class="state.sync.status === 'error' || state.sync.status === 'paused_auth' ? 'is-danger' : 'is-success'"
            aria-hidden="true"
          ></span>
          <span class="settings-nav-chevron" aria-hidden="true">
            <Icon name="enter" />
          </span>
        </button>
      </nav>

      <div class="settings-body">
        <div class="settings-mobile-bar">
          <DsButton id="settings-mobile-back" variant="quiet" size="sm" @click="callbacks.mobileBack()">
            <Icon name="back" />
            <span>设置</span>
          </DsButton>
          <span class="settings-mobile-title ds-body-strong">{{ currentMeta().label }}</span>
        </div>

        <header class="settings-category-head">
          <h2 class="settings-category-title ds-section">{{ currentMeta().label }}</h2>
          <p class="settings-category-desc ds-caption">{{ currentMeta().subtitle }}</p>
        </header>

        <section
          id="settings-panel-appearance"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-appearance"
          :hidden="currentCategory() !== 'appearance'"
        >
          <SettingsAppearanceSection :surface-visible="isSurfaceVisible()" :state="state" :model="model" :callbacks="callbacks" :artwork="dynamic?.artworks?.[dynamic.front]?.dataUrl" />
        </section>

        <section
          id="settings-panel-playback"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-playback"
          :hidden="currentCategory() !== 'playback'"
        >
          <SettingsPlaybackSection
            :state="state"
            :model="model"
            :callbacks="callbacks"
            :surface-visible="isSurfaceVisible()"
            :normalization="normalization"
            :normalization-version="normalizationVersion"
            :ai-configured="aiConfigured ?? false"
            :account="account"
          />
        </section>

        <section
          id="settings-panel-ai"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-ai"
          :hidden="currentCategory() !== 'ai'"
        >
          <SettingsAiSection
            :state="state"
            :model="model"
            :callbacks="callbacks"
            :draft-bindings="draftBindings"
            :surface-visible="isSurfaceVisible()"
          />
        </section>

        <section
          id="settings-panel-shortcuts"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-shortcuts"
          :hidden="currentCategory() !== 'shortcuts'"
        >
          <SettingsShortcutsSection :model="model" :callbacks="callbacks" />
        </section>

        <section
          id="settings-panel-sync"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-sync"
          :hidden="currentCategory() !== 'sync'"
        >
          <SettingsSyncSection
            :state="state"
            :model="model"
            :callbacks="callbacks"
            :draft-bindings="draftBindings"
            :surface-visible="isSurfaceVisible()"
          />
        </section>

        <section
          id="settings-panel-data"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-data"
          :hidden="currentCategory() !== 'data'"
        >
          <SettingsDataSection :state="state" :callbacks="callbacks" :purge-busy="purgeBusy" />
        </section>

        <section
          id="settings-panel-about"
          class="settings-tabpanel"
          role="tabpanel"
          aria-labelledby="settings-tab-about"
          :hidden="currentCategory() !== 'about'"
        >
          <SettingsAboutSection :update="update" :callbacks="callbacks" />
        </section>

        <p id="appearance-status" class="appearance-status ds-caption" role="status" aria-live="polite" :hidden="!notice?.text || (noticeCategory !== undefined && noticeCategory !== currentCategory())">{{ notice?.text }}</p>
      </div>
    </div>
  </div>
</template>
