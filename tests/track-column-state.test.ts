import assert from "node:assert/strict";
import { test } from "node:test";
import { TRACK_COLUMN_DEFAULTS, parseTrackColumnWidths, resizeTrackColumn } from "../ui/features/tracks/track-column-state.ts";

test("track column preferences accept only three finite widths within their ranges", () => {
  for (const value of [null, "{", "null", "[]", '{}', '{"uploader":"160","plays":80,"duration":72}', '{"uploader":79,"plays":80,"duration":72}', '{"uploader":160,"plays":121,"duration":72}', '{"uploader":160,"plays":80,"duration":43}']) assert.deepEqual(parseTrackColumnWidths(value), TRACK_COLUMN_DEFAULTS);
  assert.deepEqual(parseTrackColumnWidths('{"uploader":320,"plays":64,"duration":100,"other":9}'), { title: "auto", uploader: 320, pages: 64, added: 88, plays: 64, duration: 100 });
  assert.equal(resizeTrackColumn("uploader", 79), 80);
  assert.equal(resizeTrackColumn("uploader", 321), 320);
  assert.equal(resizeTrackColumn("plays", 40), 56);
  assert.equal(resizeTrackColumn("duration", 200), 100);
  assert.equal(resizeTrackColumn("duration", Number.NaN), 56);
  assert.deepEqual(TRACK_COLUMN_DEFAULTS, { title: "auto", uploader: 132, pages: 64, added: 88, plays: 72, duration: 56 });
});


test("column preferences retain legacy values and validate optional title and pages", () => {
  assert.deepEqual(parseTrackColumnWidths('{"uploader":180,"plays":90,"duration":80}'), {title:"auto",uploader:180,pages:64,added:88,plays:90,duration:80});
  const valid = {title:365,uploader:180,pages:100,added:96,plays:90,duration:80};
  assert.deepEqual(parseTrackColumnWidths(JSON.stringify(valid)), valid);
  for (const change of [{title:null},{title:239},{title:"365"},{pages:47},{pages:121},{pages:null},{added:71},{added:161}]) assert.deepEqual(parseTrackColumnWidths(JSON.stringify({...valid,...change})), TRACK_COLUMN_DEFAULTS);
  assert.equal(parseTrackColumnWidths(JSON.stringify({...valid,title:240})).title, 240);
  assert.equal(resizeTrackColumn("pages", 10), 48);
  assert.equal(resizeTrackColumn("pages", 180), 120);
});


test("saved widths retain the legacy title and both fixed-column bounds", () => {
  const saved=Object.freeze({title:600,uploader:320,pages:120,added:160,plays:120,duration:100});
  assert.deepEqual(parseTrackColumnWidths(JSON.stringify(saved)), saved);
  const minimums = {title:"auto",uploader:80,pages:48,added:72,plays:56,duration:44};
  assert.deepEqual(parseTrackColumnWidths(JSON.stringify(minimums)), minimums);
  assert.deepEqual(saved,{title:600,uploader:320,pages:120,added:160,plays:120,duration:100});
});
