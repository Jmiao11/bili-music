<script setup lang="ts">
import { computed, ref } from "vue";
import DsHit from "../../../shared/DsHit.vue";
import Icon from "../../../app/components/Icon.vue";
import { APP_NAME, APP_VERSION } from "../../../shared/app-info.ts";
import { compare, highlights, releases, type Platform } from "../highlights.ts";

const props = defineProps<{ platform: Platform; from: string | null; page: 1 | 2 }>();
const items = highlights(props.platform, props.from);
const active = ref(0);
const scene = computed(() => items[active.value].scene);
const plan = releases[APP_VERSION]?.plan?.(props.platform);
const combined = !props.from || compare(props.from, "2.0.0") < 0;
const number = (i: number) => String(i + 1).padStart(2, "0");

function move(event: KeyboardEvent, index: number) {
  const next = event.key === "ArrowDown" ? index + 1 : event.key === "ArrowUp" ? index - 1 :
    event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
  if (next === null) return;
  event.preventDefault();
  active.value = (next + items.length) % items.length;
  const list = (event.currentTarget as HTMLElement).closest("ol")!;
  list.querySelectorAll("button")[active.value].focus();
}
</script>

<template>
  <div class="record" :class="{ brief: items.length < 3, single: items.length === 1, flipped: page === 2 }">
    <div class="album" aria-hidden="true">
      <img class="vinyl" src="../../../../src-tauri/gen/android/app/src/main/res/drawable-nodpi/splash_disc.webp" alt="" draggable="false" />
      <div class="jacket">
        <div class="sleeve" :data-art="scene">
          <div class="label"><strong>{{ APP_NAME }}</strong><span>{{ number(active) }} / {{ number(items.length-1) }}</span></div>
          <div class="edition"><span>v</span>{{ APP_VERSION }}</div>
          <div :key="scene" class="artwork">
            <template v-if="scene === 'video'">
              <div class="film">
                <Icon name="play" />
                <div class="transport"><Icon name="play" active /><i class="meter"></i><Icon name="stageFull" /></div>
              </div>
              <strong class="comment">这段好好听</strong><strong class="comment">再听一遍！</strong>
            </template>
            <template v-else-if="scene === 'mobile'">
              <div class="handset"><time>02:10</time></div>
              <div class="remote"><Icon name="previous" /><Icon name="play" active /><Icon name="next" /></div>
            </template>
            <template v-else-if="scene === 'sync'">
              <div class="computer"><Icon name="sync" /></div><div class="handset"><Icon name="checked" /></div>
              <div class="transfer"><Icon name="music" /></div>
            </template>
            <template v-else-if="scene === 'queue' || scene === 'layout'">
              <div class="library">
                <div class="toolbar"><Icon :name="scene === 'layout' ? 'navHome' : 'queue'" />{{ scene === 'layout' ? '今日精选' : '播放队列' }}<Icon name="more" /></div>
                <div v-if="scene === 'layout'" class="picks"><Icon name="music" /><Icon name="play" /></div>
                <div v-for="n in (scene === 'layout' ? 1 : 3)" :key="n" class="song"><Icon name="music"/><i></i><Icon name="favorite" :active="n === 2" /></div>
              </div>
            </template>
            <template v-else-if="scene === 'mac' || scene === 'windows'">
              <div class="system"><Icon name="music" /><Icon name="volume" /><time>02:10</time></div>
              <div class="mini"><strong>{{ APP_NAME }}</strong><i class="meter"></i>
                <div><Icon name="previous" /><Icon name="play" active /><Icon name="next" /></div>
              </div>
            </template>
            <div v-else-if="scene === 'level'" class="levels">
              <i v-for="(value,i) in [35,92,53,76,28,100,62,38,81]" :key="i" :style="{ '--level': value + '%' }"></i>
            </div>
            <template v-else-if="scene === 'lyrics'">
              <strong class="glyph">樂</strong><strong class="glyph">乐</strong>
              <div class="symbol"><Icon name="enter" /></div>
            </template>
            <div v-else-if="scene === 'ai'" class="library">
              <div class="toolbar"><Icon name="settingsAi" />AI 推荐<Icon name="settings" /></div>
              <div class="song">服务商<i></i><Icon name="selectArrow" /></div>
              <div class="song">接口地址<i></i><Icon name="checked" /></div>
            </div>
            <div v-else-if="scene === 'quality'" class="library">
              <div class="toolbar"><Icon name="quality" />音质<Icon name="more" /></div>
              <div class="song">Hi-Res 无损</div>
              <div class="song">杜比<Icon name="selectCheck" /></div>
            </div>
            <div v-else-if="scene === 'words'" class="words">
              <span>把喜欢的视频</span><strong>一字一句当歌听</strong><span>再听一遍</span>
            </div>
            <div v-else class="download">
              <div class="symbol"><Icon :name="scene === 'saved' ? 'success' : 'import'" /></div>
              <strong>{{ scene === 'saved' ? '已保存队列' : '下载更新' }}</strong>
              <i class="meter"></i>
            </div>
          </div>
        </div>
        <div v-if="plan" class="sleeve reverse">
          <div class="label"><strong>{{ APP_NAME }}</strong><span>v{{ APP_VERSION }}</span></div>
          <strong class="reverse-title">不足<br>与计划</strong>
          <div class="reverse-grooves"></div>
        </div>
      </div>
    </div>
    <section v-if="page === 2" class="liner plans">
      <h3>不足与计划</h3>
      <div tabindex="0" role="region" aria-label="不足与计划详情" class="plan-body ds-body">
        <section v-for="group in plan" :key="group.title">
          <h4 class="ds-title-sm">{{ group.title }}</h4>
          <p v-for="line in group.lines" :key="line">{{ line }}</p>
        </section>
        <p class="ds-caption">反馈时请附上系统版本和「关于」页导出的诊断信息。</p>
        <p class="ds-caption">写于 v{{ APP_VERSION }}，计划可能会调整</p>
      </div>
    </section>
    <section v-else class="liner">
      <h3>更新亮点 <span v-if="combined" class="ds-caption">含 v2.0 以来的更新</span></h3>
      <ol>
        <li v-for="(item,i) in items" :key="item.title" :class="{ selected: active === i }">
          <span class="index" aria-hidden="true">{{ number(i) }}</span>
          <div><strong>{{ item.title }}</strong><p class="ds-body">{{ item.detail }}</p></div>
          <DsHit v-if="items.length > 1" :label="item.title + '。' + item.detail" :aria-pressed="active === i"
            @click="active = i" @keydown="move($event,i)" />
        </li>
      </ol>
    </section>
  </div>
</template>
