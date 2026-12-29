type UpdateInstall = {
  /** blocked：应用放的位置或权限不允许更新，error 里是原因。 */
  phase: "blocked" | "confirm" | "downloading" | "ready" | "unsaved" | "permission" | "system" | "installing" | "failed";
  /** 下载好以后可以先收起，下次点更新直接到安装这一步。 */
  visible: boolean;
  saving: boolean;
  metered: boolean | "unknown" | null;
  retry: "download" | "install";
  received: number;
  total: number | null;
  error: string;
};
type UpdateCommand = "open_update_permission" | "video_network_metered" | "open_update_notes" | "download_update" | "cancel_update_download" | "install_update";
type UpdateAdapter = {
  android?: boolean;
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  invoke<K extends UpdateCommand>(command: K, ...args: CommandArguments<K>): Promise<CommandMap[K]["result"]>;
  report(level: "warn" | "error", message: string, error: unknown): void;
};

function createUpdateInstall(read: () => Readonly<{ version: string | null; size: number | null; blocked: string | null; install: Readonly<UpdateInstall> | null }>, commit: (install: UpdateInstall | null) => void, adapter: UpdateAdapter) {
  let attempt = Date.now(); // 导入备份刷新页面后，Rust 仍记得上次取消的编号。
  const ready = (total: number | null): UpdateInstall => ({
    phase: "ready", visible: false, saving: false, metered: false, received: 0, total, error: "", retry: "download",
  });
  const show = (phase: UpdateInstall["phase"], error = "", retry: UpdateInstall["retry"] = "download") =>
    commit({ ...ready(read().size), phase, visible: true, error, retry });
  async function open(): Promise<void> {
    const { blocked, install } = read();
    if (blocked) show("blocked", blocked);
    else if (install) commit({ ...install, visible: true });
    else if (adapter.android) await confirmDownload();
    else show("confirm");
  }
  async function confirmDownload(): Promise<void> {
    const pending: UpdateInstall = { ...ready(read().size), phase: "confirm", visible: true, metered: null };
    commit(pending);
    try {
      const metered = await adapter.invoke("video_network_metered");
      if (read().install === pending) commit({ ...pending, metered });
    } catch (error) {
      if (read().install === pending) commit({ ...pending, metered: "unknown" });
      adapter.report("warn", "update network check failed:", error);
    }
  }
  function close(): void {
    const { install } = read();
    if (!install || install.phase === "installing") return;
    if (install.phase === "ready" || install.phase === "unsaved" || install.phase === "permission" || install.phase === "system" || install.retry === "install") {
      commit({ ...install, phase: "ready", visible: false, saving: false, error: "" });
      return;
    }
    const id = attempt++;
    commit(null);
    if (install.phase === "downloading") void adapter.invoke("cancel_update_download", { id }).catch(error => { adapter.report("warn", "update cancel failed:", error); });
  }
  async function notes(): Promise<void> {
    const { version, install } = read();
    if (!version || install?.phase !== "confirm" || install.metered === null) return;
    try {
      await adapter.invoke("open_update_notes", { version });
      if (read().install === install && install.error) commit({ ...install, error: "" });
    } catch (error) {
      if (read().install === install) commit({ ...install, error: String(error) });
      adapter.report("warn", "update notes failed:", error);
    }
  }
  async function download(): Promise<void> {
    const { version, install } = read();
    if (!version || install?.metered === null || !(install?.phase === "confirm" || (install?.phase === "failed" && install.retry === "download"))) return;
    if (adapter.android && install.phase === "failed") return confirmDownload();
    const current = ++attempt;
    show("downloading");
    try {
      const finished = await adapter.invoke("download_update", { version, id: current });
      if (current !== attempt) return;
      if (finished) show("ready");
      else commit(null);
    } catch (error) {
      if (current === attempt) show("failed", String(error));
      adapter.report("warn", "update download failed:", error);
    }
  }
  function progress(id: number, received: number, total: number | null): void {
    const { install } = read();
    if (id === attempt && install?.phase === "downloading") commit({ ...install, received, total: total ?? install.total });
  }
  async function install(save: () => Promise<boolean>): Promise<void> {
    const { install } = read();
    if (!install || install.saving || !(install.phase === "ready" || (install.phase === "failed" && install.retry === "install"))) return;
    commit({ ...install, phase: "ready", saving: true, error: "" });
    const pending = read().install;
    let saveTimeout = 0, saved = false;
    try {
      const timeout = new Promise<boolean>(resolve => { saveTimeout = adapter.setTimeout(() => resolve(false), 3000); });
      saved = await Promise.race([save(), timeout]);
    } catch (error) {
      adapter.report("warn", "update queue save failed:", error);
    } finally {
      adapter.clearTimeout(saveTimeout);
    }
    if (pending !== read().install) return;
    if (!saved) { show("unsaved"); return; }
    await startInstall(false);
  }
  async function force(): Promise<void> {
    if (read().install?.phase === "unsaved") await startInstall(true);
  }
  let permissionForce = false, resumes = 0;
  function resume(): void {
    resumes++;
    const phase = read().install?.phase;
    if (phase === "system") show("ready");
    else if (adapter.android && phase === "confirm") void confirmDownload();
  }
  async function permission(): Promise<void> {
    const { install } = read();
    if (install?.phase !== "permission" || install.saving) return;
    commit({ ...install, saving: true, error: "" });
    const pending = read().install;
    try {
      await adapter.invoke("open_update_permission");
      if (read().install === pending) await startInstall(permissionForce);
    } catch (error) {
      if (read().install === pending) commit({ ...install, error: String(error) });
      adapter.report("warn", "update permission failed:", error);
    }
  }
  async function startInstall(force: boolean): Promise<void> {
    const before = resumes;
    show("installing");
    try {
      const result = await adapter.invoke("install_update", { force });
      if (result === "permission") permissionForce = force;
      // 界面恢复时，系统安装页的返回事件可能先于 IPC 结果送达。
      if (result === "system") show(resumes === before ? "system" : "ready");
      else if (result === "permission" || result === "unsaved") show(result);
    } catch (error) {
      const message = String(error), invalid = "UPDATE_INVALID:";
      if (message.startsWith(invalid)) show("failed", message.slice(invalid.length));
      else show("failed", message, "install");
      adapter.report("warn", "update install failed:", error);
    }
  }
  return { open, close, notes, download, progress, install, force, permission, resume, ready };
}

export { createUpdateInstall };
export type { UpdateCommand, UpdateInstall };
