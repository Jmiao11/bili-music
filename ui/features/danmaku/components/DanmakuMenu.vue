<script setup lang="ts">
import { DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "reka-ui";
import Icon from "../../../app/components/Icon.vue";
import DsMenu from "../../../shared/DsMenu.vue";
import type { DanmakuCallbacks } from "../danmaku-port.ts";
import type { DanmakuSnapshot } from "../danmaku-state.ts";

/** 选了以后不收起，可以接着调。视频里和歌词页各调各的。 */
const props = defineProps<{ anchor: HTMLElement; danmaku: DanmakuSnapshot; video: boolean; callbacks: DanmakuCallbacks }>();
type VideoSettings = DanmakuSnapshot["video"];
const density = [["low", "少"], ["mid", "适中"], ["high", "多"]] as const;
type Row = Readonly<{ name: string; value: string; options: readonly (readonly [string, string])[]; choose(value: string): void }>;
function row<T extends string | number>(name: string, value: T, options: readonly (readonly [T, string])[], choose: (value: T) => void): Row {
  return { name, value: String(value), options: options.map(([option, label]) => [String(option), label]),
    choose: next => { const found = options.find(([option]) => String(option) === next); if (found) choose(found[0]); } };
}
function rows(): Row[] {
  const { danmaku, callbacks } = props, set = (patch: Partial<VideoSettings>) => callbacks.set({ video: { ...danmaku.video, ...patch } });
  if (!props.video) return [row("密度", danmaku.page.density, density, value => callbacks.set({ page: { density: value } }))];
  return [
    row("透明度", danmaku.video.opacity, [[40, "40%"], [60, "60%"], [80, "80%"], [100, "100%"]], opacity => set({ opacity })),
    row("字号", danmaku.video.size, [["small", "小"], ["normal", "标准"], ["large", "大"]], size => set({ size })),
    row("显示区域", danmaku.video.area, [["quarter", "1/4 屏"], ["half", "半屏"], ["full", "全屏"]], area => set({ area })),
    row("密度", danmaku.video.density, density, value => set({ density: value })),
  ];
}
</script>
<template>
  <DsMenu anchored id="danmaku-menu" label="弹幕设置" heading="弹幕" menu-class="danmaku-menu" :anchor="anchor" :on-close="() => callbacks.menu(false)">
    <DropdownMenuCheckboxItem as="button" type="button" class="danmaku-check" :model-value="danmaku.enabled" @select.prevent="callbacks.toggle()">
      <span class="quality-menu-check"><Icon v-if="danmaku.enabled" name="checked" /></span><span>显示弹幕</span>
    </DropdownMenuCheckboxItem>
    <DropdownMenuCheckboxItem as="button" type="button" class="danmaku-check" :model-value="danmaku.hideLyrics" @select.prevent="callbacks.set({ hideLyrics: !danmaku.hideLyrics })">
      <span class="quality-menu-check"><Icon v-if="danmaku.hideLyrics" name="checked" /></span><span>隐藏和歌词相同的</span>
    </DropdownMenuCheckboxItem>
    <div v-for="item in rows()" :key="item.name" class="danmaku-row">
      <span>{{ item.name }}</span>
      <DropdownMenuRadioGroup class="danmaku-options" :aria-label="item.name" :model-value="item.value">
        <DropdownMenuRadioItem v-for="[value, label] in item.options" :key="value" as="button" type="button" :value="value" @select.prevent="item.choose(value)">{{ label }}</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </div>
  </DsMenu>
</template>
