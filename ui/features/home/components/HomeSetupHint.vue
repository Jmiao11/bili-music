<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import type {PageCallbacks, HomeControls} from '../../../app/root-controls.ts';
defineProps<{model:HomeControls;callbacks:PageCallbacks}>();
</script>
<template>
              <div id="home-setup-hint" class="home-setup-hint" :hidden="model.setupHidden" :class="{ 'is-inline': model.setupInline }">
                <p class="home-setup-title" id="home-setup-title">{{ model.setupTitle }}</p>
                <p class="home-setup-sub" id="home-setup-sub">{{ model.setupSub }}</p>
                <DsButton id="home-setup-settings" variant="primary" :hidden="model.setupSettingsHidden" @click="callbacks.setup()">去设置</DsButton>
              </div>

</template>
