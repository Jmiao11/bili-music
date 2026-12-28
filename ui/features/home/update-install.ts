/** Windows 安装版的应用内更新；其他平台只打开下载页，这里一直是 null。 */
type UpdateInstall = {
  phase: "confirm" | "downloading" | "ready" | "installing" | "failed";
  /** 下载好以后可以先收起，下次点更新直接到安装这一步。 */
  visible: boolean;
  received: number;
  total: number | null;
  error: string;
};
type UpdateCommand = "download_update" | "cancel_update_download" | "install_update";
type UpdateAdapter = {
  invoke<K extends UpdateCommand>(command: K, ...args: CommandArguments<K>): Promise<CommandMap[K]["result"]>;
  report(level: "warn" | "error", message: string, error: unknown): void;
};

function createUpdateInstall(read: () => Readonly<{ version: string | null; install: Readonly<UpdateInstall> | null }>, commit: (install: UpdateInstall | null) => void, adapter: UpdateAdapter) {
  let attempt = 0;
  const show = (phase: UpdateInstall["phase"], error = "") => commit({ phase, visible: true, received: 0, total: null, error });
  function open(): void {
    const { install } = read();
    if (install) commit({ ...install, visible: true });
    else show("confirm");
  }
  function close(): void {
    const { install } = read();
    if (!install || install.phase === "installing") return;
    if (install.phase === "ready") { commit({ ...install, visible: false }); return; }
    attempt++;
    commit(null);
    if (install.phase === "downloading") void adapter.invoke("cancel_update_download").catch(error => { adapter.report("warn", "update cancel failed:", error); });
  }
  async function download(): Promise<void> {
    const { version, install } = read();
    if (!version || install?.phase === "downloading" || install?.phase === "installing") return;
    const current = ++attempt;
    show("downloading");
    try {
      const finished = await adapter.invoke("download_update", { version });
      if (current !== attempt) return;
      if (finished) show("ready");
      else commit(null);
    } catch (error) {
      if (current === attempt) show("failed", String(error));
      adapter.report("warn", "update download failed:", error);
    }
  }
  function progress(received: number, total: number | null): void {
    const { install } = read();
    if (install?.phase === "downloading") commit({ ...install, received, total });
  }
  /** 成功时应用会退出，只有失败才会回来。 */
  async function install(): Promise<void> {
    if (read().install?.phase !== "ready") return;
    show("installing");
    try { await adapter.invoke("install_update"); }
    catch (error) {
      show("failed", String(error));
      adapter.report("warn", "update install failed:", error);
    }
  }
  return { open, close, download, progress, install };
}

export { createUpdateInstall };
export type { UpdateCommand, UpdateInstall };
