<script setup lang="ts">
import DsButton from "../../../shared/DsButton.vue";
import Icon from "../../../app/components/Icon.vue";
import SearchSuggestions from "./SearchSuggestions.vue";
import type { ApplicationSnapshot } from "../../../store/application-store.ts";
import { computed } from "vue";
import type {ComponentPublicInstance} from "vue";
import type {draftBindings} from "../../../platform/draft-ports.ts";
import type {PageCallbacks} from '../../../app/root-controls.ts';
import type {SearchSnapshot} from "../search-state.ts";
import {matchingSearchHistory} from "../search-state.ts";
const props=defineProps<{draftBindings:typeof draftBindings;disabled:boolean | null; active:boolean; idle:boolean; search:SearchSnapshot; ranking:ApplicationSnapshot["home"]["ranking"]; callbacks:PageCallbacks}>();
function draftRef(value:Element|ComponentPublicInstance|null):void {
 const input=value as HTMLInputElement|null;
 props.draftBindings.search(input ? {read:()=>input.value,write:value=>{input.value=value;}} : null);
}
// 还没搜索时页面上已经列着历史和热门，输入框下面只在打字后提示。
const history = computed(() => props.search.historyOpen && props.active && !(props.idle && !props.search.historyQuery.trim()) ? matchingSearchHistory(props.search) : []);
const hot = computed(() => props.active && props.search.historyOpen && !props.idle && !props.search.historyQuery.trim() ? props.ranking : undefined);
function focusOut(event: FocusEvent): void { props.callbacks.closeSearchHistory(event.relatedTarget); }
</script>
<template>
              <form id="search-form" class="searchbar" role="search" @submit="callbacks.submit($event)" :onFocusout="active ? focusOut : undefined">
                <label class="sr-only" for="search-keyword">搜索歌曲、歌手，或粘贴 BV 号直接播放</label>
                <div class="search-field ds-input ds-input--pill ds-input--lg ds-body-strong">
                  <Icon name="search" :size="16" />
                  <input id="search-keyword" class="ds-input ds-input--pill ds-input--lg" :ref="draftRef" required placeholder="歌名、歌手、UP 主，或粘贴 BV 号" autocomplete="off"
                    :role="active && search.history.length ? 'combobox' : undefined" :aria-autocomplete="active && search.history.length ? 'list' : undefined"
                    :aria-expanded="active && search.history.length ? history.length > 0 : undefined"
                    :aria-controls="history.length ? 'search-history-list' : undefined"
                    :aria-activedescendant="history[search.historyIndex] ? 'search-history-option-' + search.historyIndex : undefined"
                    :onFocus="active ? callbacks.showSearchHistory : undefined" :onInput="active ? callbacks.showSearchHistory : undefined" />
                  <span class="search-hint sr-only">BV 号自动识别</span>
                  <DsButton id="search-button" variant="solid" type="submit" :disabled="disabled ?? undefined">搜索</DsButton>
                </div>
                <div v-if="history.length || hot?.length" class="search-history header-search-panel ds-popover" @mousedown.prevent>
                  <SearchSuggestions :history="history" :hot="hot" :selected="search.historyIndex"
                    @select="callbacks.selectSearchHistory" @remove="callbacks.deleteSearchHistory" @clear="callbacks.clearSearchHistory" />
                </div>
              </form>

</template>
