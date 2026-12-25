<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import { ref } from "vue";
import type {mainWindowRefs} from "../../../platform/main-window-refs.ts";
import type {ComponentPublicInstance} from "vue";
import type {draftBindings} from "../../../platform/draft-ports.ts";
import type {PageCallbacks, HomeControls} from '../../../app/root-controls.ts';
const props=defineProps<{mainWindowRefs:typeof mainWindowRefs;draftBindings:typeof draftBindings;model:HomeControls;callbacks:PageCallbacks}>();
const length = ref(0);
function draftRef(value:Element|ComponentPublicInstance|null):void {
 const input=value as HTMLInputElement|null;
 props.mainWindowRefs.homeHintInput(input);
 props.draftBindings.home(input ? {read:()=>input.value,write:value=>{input.value=value; length.value=value.length;}} : null);
}
// 插槽里的文字要跟父组件同步更新。
const vSync = {};
</script>
<template>
            <div id="home-hint-row" class="home-hint-row" :hidden="model.hintHidden">
              <div class="home-hint-controls">
                <div class="ds-input ds-input--pill ds-body"><input id="home-hint-input" :ref="draftRef" @input="length = ($event.target as HTMLInputElement).value.length" type="text" maxlength="60" @keydown="callbacks.hintKey($event)" aria-label="用一句话描述你现在想听什么" placeholder="用一句话描述你现在想听什么，可留空" />
                <span class="ds-input-count ds-micro">{{ length }}/60</span></div>
                <DsButton v-sync id="home-hint-apply" :button-ref="mainWindowRefs.homeHintApply" variant="primary" :disabled="model.hintDisabled" @click="callbacks.hint()">{{ model.hintText }}</DsButton>
              </div>
            </div>


</template>
