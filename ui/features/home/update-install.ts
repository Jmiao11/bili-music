type UpdateInstall = {
  /** blocked：应用放的位置或权限不允许更新，error 里是原因。 */
  phase: "blocked" | "confirm" | "downloading" | "ready" | "unsaved" | "installing" | "failed";
  /** 下载好以后可以先收起，下次点更新直接到安装这一步。 */
  visible: boolean;
  saving: boolean;
  retry: "download" | "install";
  received: number;
  total: number | null;
  error: string;
};
type UpdateCommand = "open_update_notes" | "download_update" | "cancel_update_download" | "install_update";
type UpdateAdapter = {
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  invoke<K extends UpdateCommand>(command: K, ...args: CommandArguments<K>): Promise<CommandMap[K]["result"]>;
  report(level: "warn" | "error", message: string, error: unknown): void;
};

function createUpdateInstall(read: () => Readonly<{ version: string | null; size: number | null; blocked: string | null; install: Readonly<UpdateInstall> | null }>, commit: (install: UpdateInstall | null) => void, adapter: UpdateAdapter) {
  let attempt = Date.now(); // 导入备份刷新页面后，Rust 仍记得上次取消的编号。
  const show = (phase: UpdateInstall["phase"], error = "", retry: UpdateInstall["retry"] = "download") =>
    commit({ phase, visible: true, saving: false, received: 0, total: read().size, error, retry });
  function open(): void {
    const { blocked, install } = read();
    if (blocked) show("blocked", blocked);
    else if (install) commit({ ...install, visible: true });
    else show("confirm");
  }
  function close(): void {
    const { install } = read();
    if (!install || install.phase === "installing") return;
    if (install.phase === "ready" || install.phase === "unsaved" || install.retry === "install") {
      commit({ ...install, phase: "ready", visible: false, saving: false, error: "" });
      return;
    }
    const id = attempt++;
    commit(null);
    if (install.phase === "downloading") void adapter.invoke("cancel_update_download", { id }).catch(error => { adapter.report("warn", "update cancel failed:", error); });
  }
  async function notes(): Promise<void> {
    const { version, install } = read();
    if (!version || install?.phase !== "confirm") return;
    try {
      await adapter.invoke("open_update_notes", { version });
      if (read().install === install && install.error) show("confirm");
    } catch (error) {
      if (read().install === install) show("confirm", String(error));
      adapter.report("warn", "update notes failed:", error);
    }
  }
  async function download(): Promise<void> {
    const { version, install } = read();
    if (!version || !(install?.phase === "confirm" || (install?.phase === "failed" && install.retry === "download"))) return;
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
  async function startInstall(force: boolean): Promise<void> {
    show("installing");
    try {
      if (await adapter.invoke("install_update", { force }) === "unsaved") show("unsaved");
    } catch (error) {
      show("failed", String(error), "install");
      adapter.report("warn", "update install failed:", error);
    }
  }
  return { open, close, notes, download, progress, install, force };
}

export { createUpdateInstall };
export type { UpdateCommand, UpdateInstall };
