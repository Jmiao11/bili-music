import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("paired library controls share one sticky header and one backdrop", () => {
  const shell = readFileSync(new URL("../ui/app/components/AppShell.vue", import.meta.url), "utf8");
  const table = readFileSync(new URL("../ui/features/tracks/components/TrackTable.vue", import.meta.url), "utf8");
  const css = readFileSync(new URL("../ui/styles/tracks.css", import.meta.url), "utf8");
  const headers = [...table.matchAll(/<div v-if="sticky" class="library-sticky-header"[^>]*>([^]*?)\n    <\/div>/g)].map(match => match[1]);
  assert.equal(headers.length, 1);
  const header = headers[0];
  assert.equal((header.match(/<DynamicBackground\b[^>]*\bsticky\s*\/>/g) ?? []).length, 1);
  assert.match(header, /<LibraryFilterBar\b(?![^>]*:backdrop)[\s\S]*?\/>\s*<\/div>\s*<TrackColumns\b(?![^>]*:backdrop)[\s\S]*?:list="listId"/);
  for (const list of ["favorites-list", "recent-list", "playlist-tracks", "collection-results"]) {
    assert.match(shell, new RegExp(`<TrackTable[\\s\\S]*?list-id="${list}"[\\s\\S]*?:sticky="true"`), list);
  }
  assert.match(css, /\n\.library-sticky-header \{[^}]*position: sticky;[^}]*top: 0;[^}]*pointer-events: none;/);
  assert.match(css, /\.library-sticky-header > \.track-columns, \.library-sticky-bar > \.library-filter-bar, \.is-stuck > \.library-sticky-bar \{ pointer-events: auto; \}/);
  assert.doesNotMatch(css, /\.library-filter-bar\s*\+\s*\.track-columns\s*\{/);
});
