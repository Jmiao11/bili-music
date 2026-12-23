import assert from "node:assert/strict";
import { test } from "node:test";
import { installErrorLog } from "../ui/platform/error-log.ts";

function harness() {
  const target = new EventTarget(), messages: string[] = [];
  const invoke = (command: string, args: { message: string }) => {
    assert.equal(command, "record_frontend_error");
    messages.push(args.message);
    return Promise.reject(new Error("disk full"));
  };
  installErrorLog(target as unknown as Window, invoke as unknown as CommandInvoke);
  const fire = (type: string, fields: object) => target.dispatchEvent(Object.assign(new Event(type), fields));
  return { messages, fire };
}

test("uncaught errors and rejections report a bounded summary without serializing objects", async () => {
  const h = harness();
  h.fire("error", { message: "Uncaught TypeError: x", filename: "http://tauri.localhost/assets/main.js", lineno: 3, colno: 7 });
  h.fire("unhandledrejection", { reason: new RangeError("too long") });
  h.fire("unhandledrejection", { reason: { apiKey: "secret" } });
  h.fire("unhandledrejection", { reason: "x".repeat(5_000) });
  // 上报自身失败不得再产生未处理的 rejection。
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.messages.slice(0, 3), [
    "Uncaught TypeError: x @main.js:3:7",
    "unhandled rejection RangeError: too long",
    "unhandled rejection non-error object",
  ]);
  assert.equal(h.messages[3].length, 500);
});

test("an error storm stops reporting after the session limit", () => {
  const h = harness();
  for (let index = 0; index < 200; index += 1) h.fire("unhandledrejection", { reason: `failure ${index}` });
  assert.equal(h.messages.length, 50);
});
