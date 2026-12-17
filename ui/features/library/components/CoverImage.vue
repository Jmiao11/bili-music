<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from "vue";
import Icon from "../../../app/components/Icon.vue";
import {
  coverFallbackChain,
  isCoverFailed,
  isCoverLoaded,
  markCoverFailed,
  markCoverLoaded,
  waitCoverRetry,
  type CoverBucket,
} from "../cover-art.ts";

const props = withDefaults(defineProps<{
  src?: string;
  bucket?: CoverBucket;
  lazy?: boolean;
  iconSize?: number;
  draggable?: boolean;
  placeholderClass?: string;
}>(), {
  src: "",
  bucket: "original",
  lazy: true,
  iconSize: 16,
  draggable: undefined,
  placeholderClass: "",
});

const emit = defineEmits<{ resolved: [url: string] }>();

const chain = computed(() => coverFallbackChain(props.src, props.bucket));
const candidateIndex = shallowRef(0);
const retried = shallowRef(false);
const retryNonce = shallowRef(0);
const retrying = shallowRef(false);
const exhausted = shallowRef(false);
let attemptVersion = 0;

function firstAvailableIndex(urls: readonly string[]): number {
  return urls.findIndex(url => !isCoverFailed(url));
}

watch(
  chain,
  nextChain => {
    attemptVersion += 1;
    retried.value = false;
    retryNonce.value = 0;
    retrying.value = false;
    const index = firstAvailableIndex(nextChain);
    if (index < 0) {
      candidateIndex.value = 0;
      exhausted.value = true;
      emit("resolved", "");
      return;
    }
    candidateIndex.value = index;
    exhausted.value = false;
    const initialUrl = nextChain[index];
    emit("resolved", isCoverLoaded(initialUrl) ? initialUrl : "");
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  attemptVersion += 1;
});

const activeUrl = computed(() => (exhausted.value || retrying.value ? "" : (chain.value[candidateIndex.value] ?? "")));

function onLoad(): void {
  const url = activeUrl.value;
  if (!url) return;
  markCoverLoaded(url);
  emit("resolved", url);
}

function onError(): void {
  const failedUrl = activeUrl.value;
  if (!failedUrl) return;
  const urls = chain.value;
  const nextIndex = urls.findIndex((url, index) => index > candidateIndex.value && !isCoverFailed(url));
  if (nextIndex >= 0) {
    markCoverFailed(failedUrl);
    emit("resolved", "");
    candidateIndex.value = nextIndex;
    retried.value = false;
    retryNonce.value = 0;
    return;
  }
  if (!retried.value) {
    retried.value = true;
    retrying.value = true;
    emit("resolved", "");
    const version = attemptVersion;
    void waitCoverRetry(failedUrl).then(() => {
      if (version !== attemptVersion) return;
      retrying.value = false;
      retryNonce.value += 1;
    });
    return;
  }
  markCoverFailed(failedUrl);
  exhausted.value = true;
  emit("resolved", "");
}
</script>

<template>
  <img
    v-if="activeUrl"
    :key="`${activeUrl}#${retryNonce}`"
    :src="activeUrl"
    alt=""
    :loading="lazy ? 'lazy' : undefined"
    decoding="async"
    referrerpolicy="no-referrer"
    :draggable="draggable"
    @load="onLoad"
    @error="onError"
  />
  <span v-else-if="placeholderClass" :class="placeholderClass" aria-hidden="true" />
  <Icon v-else name="note" :size="iconSize" />
</template>
