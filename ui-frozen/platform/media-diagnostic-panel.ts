// ui50 安卓测试版：自包含媒体按键诊断浮层。
// 仅在 Android 安装；节点挂在 document.body（Vue #app 宿主之外），不参与组件渲染与 store。
// 目的：朋友真机远程安装后，通过面板截图/复制日志定位“控制中心三键无响应”断点。

import {
  getAndroidMediaDiagnostics,
  probeAndroidMediaPlugin,
  isAndroidPlatform,
} from "./android-media-session.ts";

const BUTTON_ID = "bm-media-diag-fab";
const PANEL_ID = "bm-media-diag-panel";
const POLL_MS = 800;
const MAX_LOG_LINES = 40;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  style: Partial<CSSStyleDeclaration>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node.style, style);
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString("zh-CN", { hour12: false });
}

function buildReport(): string {
  const diag = getAndroidMediaDiagnostics();
  const logs = window.__playbackDiagLog ?? [];
  const lines = logs
    .slice(-MAX_LOG_LINES)
    .map((entry) => `[${entry.timestamp}] ${entry.category}: ${entry.message}`);
  return [
    "=== Bili Music 媒体诊断 (ui50) ===",
    `time: ${new Date().toISOString()}`,
    `platform: ${diag.platform}`,
    `bridgeAvailable: ${diag.bridgeAvailable}`,
    `invokeAvailable: ${diag.invokeAvailable}`,
    `eventAvailable: ${diag.eventAvailable}`,
    `listenerInstalled: ${diag.listenerInstalled}`,
    `listenerRetries: ${diag.listenerRetries}`,
    `listenError: ${diag.listenError ?? "null"}`,
    `initialize: ${diag.initializeState}${diag.initializeError ? ` (${diag.initializeError})` : ""}`,
    `lastAction: ${diag.lastAction ?? "null"} @ ${diag.lastActionAt ?? "—"}`,
    `lastForward: ${diag.lastForward ?? "null"}`,
    `lastInvokeError: ${diag.lastInvokeError ?? "null"}`,
    `onActionCalled: ${diag.onActionCalled}`,
    `listenSettled: ${diag.listenSettled}`,
    `registerMode: ${diag.registerMode}`,
    `registerListenerResult: ${diag.registerListenerResult || "—"}`,
    `coreKeys: ${diag.coreKeys || "—"}`,
    `lastRawPayload: ${diag.lastRawPayload ?? "null"}`,
    `registerBridge: ${diag.registerBridge || "—"}`,
    `navigatorMediaSession: ${diag.navigatorMediaSession}`,
    `platformDataset: ${diag.platformDataset || "—"}`,
    `tauriKeys: ${diag.tauriKeys || "—"}`,
    `initializeResult: ${diag.initializeResult}`,
    `probeSteps: ${diag.probeSteps.length ? diag.probeSteps.join(" | ") : "—"}`,
    "--- recent diag log ---",
    ...lines,
  ].join("\n");
}

export function installMediaDiagnosticPanel(): void {
  if (typeof window === "undefined" || !isAndroidPlatform()) return;
  if (document.getElementById(BUTTON_ID)) return;

  const fab = el(
    "button",
    {
      position: "fixed",
      // 下移到系统状态栏与顶部“刷新/同步”按钮之下，避免与状态栏重叠导致点不到。
      left: "12px",
      top: "52px",
      zIndex: "99999",
      padding: "6px 10px",
      borderRadius: "999px",
      border: "1px solid rgba(255,255,255,.28)",
      background: "rgba(20,22,28,.78)",
      color: "#fff",
      fontSize: "12px",
      fontWeight: "700",
      lineHeight: "1.2",
      backdropFilter: "blur(8px)",
      WebkitBackdropFilter: "blur(8px)",
      cursor: "pointer",
    },
    "媒体诊断",
  );
  fab.id = BUTTON_ID;
  document.body.appendChild(fab);

  // 把悬浮钮贴到首页“发现音乐”标题右侧同一行（屏幕左半区），避开右侧刷新/同步与系统状态栏。
  const positionFab = (): void => {
    const title = document.querySelector<HTMLElement>("#view-home .home-head h1");
    if (title) {
      const rect = title.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.top >= 0) {
        const fabHeight = fab.getBoundingClientRect().height || 30;
        const left = Math.round(rect.right + 10);
        const top = Math.round(rect.top + (rect.height - fabHeight) / 2);
        fab.style.left = `${left}px`;
        fab.style.top = `${Math.max(top, 40)}px`;
        fab.style.right = "auto";
        return;
      }
    }
    fab.style.left = "12px";
    fab.style.top = "52px";
    fab.style.right = "auto";
  };
  positionFab();
  window.addEventListener("resize", positionFab);
  window.addEventListener("scroll", positionFab, true);
  window.setInterval(positionFab, 1200);

  let panel: HTMLDivElement | null = null;
  let timer: number | null = null;
  let statusPre: HTMLPreElement | null = null;
  let actionLine: HTMLDivElement | null = null;
  let logPre: HTMLPreElement | null = null;
  let testBtn: HTMLButtonElement | null = null;

  const stop = (): void => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    if (panel) {
      panel.remove();
      panel = null;
    }
    statusPre = null;
    actionLine = null;
    logPre = null;
    testBtn = null;
  };

  const render = (): void => {
    if (!statusPre || !actionLine || !logPre) return;
    const diag = getAndroidMediaDiagnostics();
    actionLine.textContent = diag.lastAction
      ? `最近系统按键：${diag.lastAction}（${formatTime(diag.lastActionAt)}）`
      : "尚未收到控制中心媒体按键事件";

    const rows: Array<[string, string]> = [
      ["平台", diag.platform],
      ["桥接可用", String(diag.bridgeAvailable)],
      ["invoke", String(diag.invokeAvailable)],
      ["event", String(diag.eventAvailable)],
      ["监听已装", String(diag.listenerInstalled)],
      ["监听重试", String(diag.listenerRetries)],
      ["监听错误", diag.listenError ?? "无"],
      ["插件初始化", `${diag.initializeState}${diag.initializeError ? ` / ${diag.initializeError}` : ""}`],
      ["最近转发", diag.lastForward ?? "无"],
      ["invoke 错误", diag.lastInvokeError ?? "无"],
      ["onAction 已调用", String(diag.onActionCalled)],
      ["listen 状态", diag.listenSettled],
      ["注册方式", diag.registerMode || "—"],
      ["注册结果", diag.registerListenerResult || "—"],
      ["core 键", diag.coreKeys || "—"],
      ["原始事件", diag.lastRawPayload ?? "无"],
      ["注册时桥", diag.registerBridge || "—"],
      ["navigator.mediaSession", String(diag.navigatorMediaSession)],
      ["platform dataset", diag.platformDataset || "—"],
      ["TAURI 键", diag.tauriKeys || "—"],
      ["初始化结果", diag.initializeResult],
      ["探测步骤", diag.probeSteps.length ? diag.probeSteps.join(" | ") : "—"],
    ];
    statusPre.textContent = rows.map(([key, value]) => `${key}: ${value}`).join("\n");

    const logs = window.__playbackDiagLog ?? [];
    logPre.textContent =
      logs
        .slice(-MAX_LOG_LINES)
        .map((entry) => `[${entry.timestamp}] ${entry.category}: ${entry.message}`)
        .join("\n") || "（暂无诊断日志）";
    logPre.scrollTop = logPre.scrollHeight;
  };

  const copyReport = async (): Promise<void> => {
    const text = buildReport();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      textarea.remove();
    } catch {
      // 剪贴板不可用时忽略，用户仍可截图面板。
    }
  };

  const open = (): void => {
    if (panel) return;

    const overlay = el("div", {
      position: "fixed",
      inset: "0",
      zIndex: "100000",
      background: "rgba(0,0,0,.55)",
      display: "flex",
      alignItems: "flex-end",
      justifyContent: "center",
    });
    overlay.id = PANEL_ID;

    const card = el("div", {
      width: "min(96vw, 440px)",
      maxHeight: "90vh",
      overflowY: "auto",
      background: "#14161c",
      color: "#e9e9ee",
      borderRadius: "16px 16px 0 0",
      padding: "14px 14px calc(14px + env(safe-area-inset-bottom, 0px))",
      boxShadow: "0 -8px 30px rgba(0,0,0,.5)",
      fontFamily: "system-ui, -apple-system, sans-serif",
    });
    overlay.appendChild(card);

    card.appendChild(
      el("div", { fontSize: "16px", fontWeight: "800", marginBottom: "8px" }, "媒体按键诊断（ui50 测试版）"),
    );

    card.appendChild(
      el(
        "div",
        {
          background: "rgba(255,200,60,.12)",
          border: "1px solid rgba(255,200,60,.35)",
          borderRadius: "10px",
          padding: "8px 10px",
          fontSize: "12.5px",
          lineHeight: "1.55",
          marginBottom: "10px",
        },
        "操作：① 在 App 内播放一首歌；② 先下拉【通知栏】（不是控制中心）找到 Bili Music 媒体通知，点通知上的 上一首/暂停/下一首，回面板看“最近系统按键”；③ 再下拉【控制中心】点媒体卡片三键；④ 截图本面板或点“复制诊断日志”发回开发者。",
      ),
    );

    actionLine = el("div", { fontSize: "13px", fontWeight: "700", color: "#ffd479", marginBottom: "8px" });
    card.appendChild(actionLine);

    statusPre = el("pre", {
      margin: "0 0 10px",
      padding: "8px 10px",
      background: "#0c0d11",
      borderRadius: "8px",
      fontSize: "11.5px",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap",
      wordBreak: "break-all",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    });
    card.appendChild(statusPre);

    card.appendChild(el("div", { fontSize: "12px", fontWeight: "700", margin: "2px 0 6px", color: "#b9bcc7" }, "最近诊断日志"));

    logPre = el("pre", {
      margin: "0 0 12px",
      padding: "8px 10px",
      background: "#0c0d11",
      borderRadius: "8px",
      fontSize: "10.5px",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap",
      wordBreak: "break-all",
      maxHeight: "30vh",
      overflowY: "auto",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    });
    card.appendChild(logPre);

    const buttonRow = el("div", { display: "flex", gap: "8px", flexWrap: "wrap" });
    card.appendChild(buttonRow);

    testBtn = el(
      "button",
      {
        flex: "1 1 auto",
        padding: "10px 12px",
        borderRadius: "10px",
        border: "none",
        background: "#3b82f6",
        color: "#fff",
        fontSize: "13px",
        fontWeight: "700",
        cursor: "pointer",
      },
      "测试插件连接",
    );
    const copyBtn = el(
      "button",
      {
        flex: "1 1 auto",
        padding: "10px 12px",
        borderRadius: "10px",
        border: "1px solid rgba(255,255,255,.2)",
        background: "#23262f",
        color: "#fff",
        fontSize: "13px",
        fontWeight: "700",
        cursor: "pointer",
      },
      "复制诊断日志",
    );
    const closeBtn = el(
      "button",
      {
        flex: "0 0 auto",
        padding: "10px 16px",
        borderRadius: "10px",
        border: "none",
        background: "#3a3f4b",
        color: "#fff",
        fontSize: "13px",
        fontWeight: "700",
        cursor: "pointer",
      },
      "关闭",
    );
    buttonRow.appendChild(testBtn);
    buttonRow.appendChild(copyBtn);
    buttonRow.appendChild(closeBtn);

    testBtn.addEventListener("click", () => {
      if (!testBtn) return;
      const button = testBtn;
      button.disabled = true;
      button.textContent = "测试中…";
      void probeAndroidMediaPlugin().then((ok) => {
        button.disabled = false;
        button.textContent = ok ? "连接成功 ✓" : "连接失败 ✗";
        render();
        window.setTimeout(() => {
          button.textContent = "测试插件连接";
        }, 2000);
      });
    });
    copyBtn.addEventListener("click", () => {
      void copyReport();
      copyBtn.textContent = "已复制 ✓";
      window.setTimeout(() => {
        copyBtn.textContent = "复制诊断日志";
      }, 1800);
    });
    closeBtn.addEventListener("click", stop);
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) stop();
    });

    document.body.appendChild(overlay);
    panel = overlay;
    render();
    timer = window.setInterval(render, POLL_MS);
  };

  fab.addEventListener("click", open);
}
