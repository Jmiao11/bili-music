import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("paired library controls share one sticky header and one backdrop", () => {
  const shell = readFileSync(new URL("../ui/app/components/AppShell.vue", import.meta.url), "utf8");
  const table = readFileSync(new URL("../ui/features/tracks/components/TrackTable.vue", import.meta.url), "utf8");
  const css = readFileSync(new URL("../ui/styles.css", import.meta.url), "utf8");
  const headers = [...table.matchAll(/<div v-if="sticky" class="library-sticky-header"[^>]*>([^]*?)<\/div>/g)].map(match => match[1]);
  assert.equal(headers.length, 1);
  const header = headers[0];
  assert.equal((header.match(/<DynamicBackground\b[^>]*\bsticky\s*\/>/g) ?? []).length, 1);
  assert.match(header, /<LibraryFilterBar\b(?![^>]*:backdrop)[\s\S]*?\/>\s*<TrackColumns\b(?![^>]*:backdrop)[\s\S]*?:list="listId"/);
  for (const list of ["favorites-list", "recent-list", "playlist-tracks", "collection-results"]) {
    assert.match(shell, new RegExp(`<TrackTable[\\s\\S]*?list-id="${list}"[\\s\\S]*?:sticky="true"`), list);
  }
  assert.match(css, /\.library-search-surface > \.library-sticky-header \{[^}]*position: sticky;[^}]*top: 0;[^}]*container: library-sticky \/ scroll-state;/);
  assert.match(css, /\.library-sticky-header > :is\(\.library-filter-bar, \.track-columns\) \{[^}]*position: static;/);
  assert.doesNotMatch(css, /\.library-filter-bar\s*\+\s*\.track-columns\s*\{/);
});
