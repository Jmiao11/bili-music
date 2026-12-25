<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useTemplateRef } from "vue";
import Viewer from "viewerjs";
import DsIconButton from "./DsIconButton.vue";
import { registerSheet } from "./sheet.ts";

const props = defineProps<{ pictures: readonly string[]; start: number }>();
const emit = defineEmits<{ close: [] }>();
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
const gallery = useTemplateRef<HTMLDivElement>("gallery");
const index = ref(props.start);
const status = ref("正在加载图片…");
let viewer: Viewer;
let active: HTMLImageElement;
let fittedWidth = 0;

function close() {
  emit("close");
}
function toggleZoom() {
  if (active.width > fittedWidth) viewer.reset();
  else viewer.zoom(1);
}
let unregister: (() => void) | undefined;
onMounted(() => {
  unregister = registerSheet(close);
  const host = dialog.value!;
  host.showModal();
  viewer = new Viewer(gallery.value!, {
    container: host, initialViewIndex: props.start, url: "data-full", inheritedAttributes: ["referrerpolicy"],
    navbar: false, title: false, button: false, toolbar: false, navigation: false, tooltip: false,
    transition: false, keyboard: false, rotatable: false, preload: false, toggleOnDblclick: false,
    zoomOnWheel: true, slideOnTouch: true, zoomOnTouch: true, zIndex: 0,
    view(event) {
      index.value = event.detail.index;
      status.value = "正在加载图片…";
      const image = event.detail.image;
      active = image;
      image.addEventListener("error", () => {
        if (active === image) status.value = "图片加载失败";
      }, { once: true });
      image.addEventListener("dblclick", toggleZoom);
    },
    viewed(event) {
      if (active !== event.detail.image) return;
      fittedWidth = active.width;
      status.value = active.naturalWidth ? "" : "图片加载失败";
    },
    hidden: close,
  });
  viewer.show();
});
onBeforeUnmount(() => {
  unregister?.();
  viewer.destroy();
  dialog.value?.close();
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="ds-image-preview" aria-label="图片预览"
      @keydown.stop @keydown.esc.prevent="close" @cancel.prevent="close"
      @keydown.left.prevent="viewer.prev(true)" @keydown.right.prevent="viewer.next(true)">
      <div ref="gallery" hidden>
        <img v-for="(url, i) in pictures" :key="i" :data-full="url" :alt="'图片 ' + (i + 1)" referrerpolicy="no-referrer" />
      </div>
      <div class="preview-tools ds-caption">
        <DsIconButton label="关闭图片预览" icon="close" autofocus @click="close" />
        <template v-if="pictures.length > 1">
          <DsIconButton label="上一张" icon="previousItem" @click="viewer.prev(true)" />
          <span aria-live="polite">{{ index + 1 }} / {{ pictures.length }}</span>
          <DsIconButton label="下一张" icon="nextItem" @click="viewer.next(true)" />
        </template>
        <DsIconButton label="缩小" icon="zoomOut" :disabled="!!status" @click="viewer.zoom(-0.25)" />
        <DsIconButton label="放大" icon="zoomIn" :disabled="!!status" @click="viewer.zoom(0.25)" />
      </div>
      <span v-if="status" class="preview-status ds-body" role="status">{{ status }}</span>
    </dialog>
  </Teleport>
</template>
