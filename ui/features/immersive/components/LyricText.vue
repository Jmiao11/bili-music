<script setup lang="ts">
/** 一句歌词或译文，按短句和词分块换行。 */
defineProps<{ phrases: readonly (readonly string[])[] }>();
</script>
<template>
  <template v-if="phrases.length === 1 && phrases[0].length === 1">{{ phrases[0][0] }}</template>
  <span v-for="(units, key) in phrases" v-else :key="key" class="lyric-phrase"><template v-if="units.length === 1">{{ units[0] }}</template><template v-else><span v-for="(unit, at) in units" :key="at" class="lyric-unit">{{ unit }}</span></template></span>
</template>
