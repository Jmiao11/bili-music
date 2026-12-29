<script setup lang="ts">
import Icon from "../../../app/components/Icon.vue";
import type { HomeSnapshot } from "../../../store/app-state.ts";
defineProps<{ model: HomeSnapshot["update"]; onOpen: () => void }>();
</script>

<template>
  <div class="home-update-notice">
    <button v-if="model.version" id="home-update-button" class="home-update-button" type="button" :disabled="model.opening || model.checking" :title="model.blocked || (model.installable ? '下载并安装新版本' : '在系统浏览器打开 GitHub 发布页，下载最新版本')" @click="onOpen">
      <span v-if="model.opening || model.error">{{ model.opening ? '正在打开…' : '打开失败，点击重试' }}</span>
      <span v-else><span class="update-prefix">发现</span>新版本 v{{ model.version }}</span>
      <Icon v-if="!model.installable && !model.blocked" name="openExternal" />
    </button>
    <span id="home-update-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ model.opening || !model.version ? '' : model.error ? '无法打开 GitHub 发布页，请点击更新提示重试。' : `发现新版本 v${model.version}，${model.blocked ? '暂时不能直接更新，点开查看原因' : model.installable ? '可以直接更新' : '可前往 GitHub 发布页下载'}。` }}</span>
  </div>
</template>
