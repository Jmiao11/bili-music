import assert from "node:assert/strict";
import { test } from "node:test";
import { progressPageMatches } from "../ui/features/playback/playback-policy.ts";

test("startup follows a reordered CID and only falls back to page for legacy snapshots", () => {
  const pages = [{ page: 1, cid: 22 }, { page: 2, cid: 11 }];
  assert.equal(pages.find(p => progressPageMatches({ page: 1, cid: 11 }, p)), pages[1]);
  assert.equal(pages.find(p => progressPageMatches({ page: 1, cid: null }, p)), pages[0]);
  assert.equal(pages.find(p => progressPageMatches({ page: 1, cid: 33 }, p)), undefined);
});
