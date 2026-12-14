<script setup lang="ts">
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
</script>
<template>
            <div id="home-hint-row" class="home-hint-row" :hidden="model.hintHidden">
              <div class="home-hint-controls">
                <div class="ds-input ds-input--pill ds-body"><input id="home-hint-input" :ref="draftRef" @input="length = ($event.target as HTMLInputElement).value.length" type="text" maxlength="60" @keydown="callbacks.hintKey($event)" aria-label="用一句话描述你现在想听什么" placeholder="用一句话描述你现在想听什么，可留空" />
                <span class="ds-input-count ds-micro">{{ length }}/60</span></div>
                <button id="home-hint-apply" :ref="element => mainWindowRefs.homeHintApply(element as HTMLButtonElement|null)" class="ds-btn ds-btn--primary ds-label" type="button" :disabled="model.hintDisabled" @click="callbacks.hint()">{{ model.hintText }}</button>
              </div>
            </div>


</template>
