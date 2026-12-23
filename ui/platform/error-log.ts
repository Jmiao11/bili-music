// 只上报文字摘要：类型、消息、文件名与行列；不序列化事件或错误对象，落盘前由 Rust 统一脱敏。
const MAX_REPORTS = 50;

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return typeof error === "string" ? error : `non-error ${typeof error}`;
}

function installErrorLog(target: Window, invoke: CommandInvoke): void {
  let remaining = MAX_REPORTS;
  const report = (message: string): void => {
    if (remaining-- <= 0) return;
    void invoke("record_frontend_error", { message: message.slice(0, 500) }).catch(() => {});
  };
  target.addEventListener("error", event => {
    report(`${event.message} @${(event.filename || "").split("/").pop()}:${event.lineno}:${event.colno}`);
  });
  target.addEventListener("unhandledrejection", event => { report(`unhandled rejection ${describe(event.reason)}`); });
}

export { installErrorLog };
