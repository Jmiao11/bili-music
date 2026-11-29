# 云同步：KeePass 模型

以 KeePass 的组织方式同步资料库：一个自包含的云端文件、每条记录自带修改时间、删除进清单、手动"同步"一次完成双向合并。不做字段级合并、不做后台队列、不做退避重试。

## 1. 范围

**同步**：收藏、歌单、听歌记录。
**不同步**：播放进度与队列、快捷键、响度、外观与背景图、禁用分 P、搜索历史、AI 配置（含 Key）、全部缓存。
**不动**：取流链路、播放/请求状态机、G0（199/155）、四项 IPC listen、迷你窗、同步渲染路径。

## 2. 数据模型

### 2.1 本地文件（结构不变，只多两个字段）

`favorites.json` / `playlists.json` 的 `version` 仍是 1/2，新增：

```json
{
  "version": 1,
  "items": [ … ],
  "times": { "video:bv1xxx": "1795866123960", "collection:123": "…" },
  "orderAt": "1795866123960"
}
```

歌单文件同理，键空间：

| 键 | 含义 |
| --- | --- |
| `video:<bv>` / `collection:<id>` | 收藏条目、歌单条目的修改时间 |
| `pl/<id>` | 歌单整体修改时间（改名、增删歌曲、内部排序） |
| `pl/<id>/item/<entryKey>` | 歌单内单条目的修改时间 |
| `@order` | 收藏整表排序时间 |
| `pl/<id>/@order` | 歌单内排序时间 |

读旧文件时缺省为空；旧程序读到这两个字段只会忽略。**没有迁移、不建保护备份、不升版本。**

### 2.2 删除清单 `deleted.json`

```json
{ "version": 1, "items": [ { "key": "fav/video:bv1xxx", "at": "1795866123960" } ] }
```

- 键带容器：`fav/…`、`pl/<id>`、`pl/<id>/item/…`。删收藏不会误删同名歌单条目。
- 180 天清理；重新加入写更大的时间即可复活。
- 与 KeePass 的 `DeletedObjects` 一一对应。

### 2.3 云端 `bili-music-sync.json`

```json
{
  "format": "bili-music-sync",
  "version": 1,
  "device": "win-…",
  "revision": 12,
  "generatedAt": "…",
  "favorites": { … },
  "playlists": { … },
  "history": { … },
  "deleted": { … }
}
```

合集条目**自包含**（带 `snapshot`），拉取时不再二次请求合集接口。上限 8 MB，超限拒绝。

### 2.4 本地配置 `sync-config.json`

地址（含目录）、账号、应用密码、设备标识、检查间隔、改动后上传延迟、退避与限流开关、退出前补同步开关、上次同步/检查时间与 ETag。不进导出、不进日志、不进快照。密码是坚果云单独生成的应用密码。旧的“地址 + 目录”两栏在读取时自动拼接成一条地址并写回。

## 3. 合并规则

`merge(local, remote, now) -> Vault`，纯函数：

1. 删除清单先并集，取较大的删除时间，清理 180 天前的记录。
2. 收藏逐条并集，身份 `video:<bv>` / `collection:<id>`：
   - 删除时间 ≥ 记录时间 → 丢弃；重新加入的记录时间更大 → 保留。
   - 两端都有 → 时间大的整条胜，相等取本地。
   - 顺序取 `orderAt` 大的一端，另一端独有条目按时间升序追加。
3. 歌单逐单并集，身份 `id`：整单时间大的胜（改名、加删歌、内部排序都算修改）；单曲条目再按 `pl/<id>/item/*` 逐条并集，避免 A 加歌、B 删另一首互相覆盖。
4. 听歌记录按 bvid：`count` 取 max、`lastPlayedAt` 取 max，截 200。
5. 合并幂等：`merge(A, A) = A`。

时间相等的取舍固定在本地优先，保证重复同步收敛。

## 4. 同步流程

```
判定本地/云端是否需要动作：
  本地脏（四个数据文件 mtime > lastLocalMtime）
      → 静默 debounceSeconds 后走一次完整同步（GET → 合并 → PUT），保证云端新增不丢
  本地干净 → PROPFIND Depth:0 取元数据（约 0.5 KB）
      修改时间（或 ETag）与 lastModified/lastEtag 相同 → 什么都不做，记 lastCheckAt
      变了或文件不存在 → GET → 合并 → 有必要才 PUT
PUT 冲突（412）：重拉、重合并、重推，最多两轮
```

- 云端 404：视为空库，先 `MKCOL` 目录，再 PUT。
- 412（另一台刚推过）：重新 GET、重新合并、再 PUT，最多两轮。
- 断网、401、超时：本轮失败，界面显示原因，下次点按钮重试。没有 pending 队列。
- 合并结果与云端完全一致（含 `device` 头）时跳过 PUT，只更新时间戳，并把云端 `revision` 和 `ETag` 写回配置，避免空转抬 `revision`、也避免本地版本号长期落后。
- 后台同步失败时把原因写回 `sync-config.json` 的 `lastError`，不覆盖 `lastSyncAt`；成功时自动清空。
- 锁内必须重新读本地，`StorageGuard` 不跨 await。

单次请求量：无变化时的检查是 1 次 PROPFIND（约 0.5 KB）；真上传时 1 PUT（约 59 KB）+ 1 PROPFIND 记修改时间；真拉取时 1 GET + 1 PROPFIND + 1 PUT。坚果云 `HEAD` 不回 ETag、条件 GET 不回 304，其 PROPFIND 实测也不返回 `getetag`（只有大小和修改时间），所以比较以 `getlastmodified` 为主、大小兜底；GET 返回的 ETag 仍用于 PUT 的 `If-Match`。

## 5. 触发

| 动作 | 说明 |
| --- | --- |
| 设置页"立即同步" | 一次完成双向；首页标题栏"同步"按钮同一命令 |
| 改动后自动上传 | 四个数据文件 mtime 变化后，静默 `debounceSeconds`（默认 600，0 表示立刻）再同步 |
| 定时检查云端 | 每 `checkSeconds`（默认 300，0 表示关闭）发一次 PROPFIND，ETag 变了才同步 |
| 空闲退避 | 勾选后，连续 3 次检查无变化把间隔升到第一档（默认 600），6 次升到上限（默认 1200）；一旦有变化立刻回落 |
| 单设备限流 | 勾选后每 30 分钟最多 120 次请求；超出则跳过本轮，等窗口滚动。四台设备合计仍在免费版 600 次以内 |
| 退出前补同步 | 勾选（默认不勾）且本地有未上传改动时，关闭主窗先按住退出、最多等 8 秒完成一次同步再退出 |

后台循环每 5 秒看一次配置与本地 mtime，启动 20 秒后开始。检查间隔带 ±15% 抖动，避免多台设备同一秒发请求。

## 6. 与 ZIP 导入导出

- 导出排除所有 `sync-config.json*`、`deleted.json*`（以及既有 `.tmp` / `.bak` / 保护备份），压缩包里不会带 WebDAV 密码——改名前缀的文件（如手工留的 `.bak`）同样被排除。
- 导入 = 本地权威：清空本机删除清单，并把导入的收藏/歌单及其顺序的修改时间刷成当前时间，防止云端旧墓碑把刚恢复的条目再删掉；随后同步一次即覆盖云端。

## 7. 命令

| 命令 | 说明 |
| --- | --- |
| `get_sync_config` | 读取配置（密码不回传前端） |
| `save_sync_config` | 规范化并保存；密码留空则沿用已保存值，设备标识/ETag/revision 由后端维护 |
| `test_sync_connection` | MKCOL + GET 探测，不写数据 |
| `sync_now` | 完整同步，返回条目数与被下载标记 |

界面入口：设置 → 数据与隐私 → 云同步（WebDAV）——地址（含目录）/ 账号 / 应用密码 / 检查间隔 / 改动后上传延迟 / 空闲退避（两档秒数）/ 单设备限流 / 退出前补同步，三个按钮（保存设置、测试连接、立即同步）同一行；首页标题栏另有"同步"快捷按钮。"保存设置"只写本机配置，不传输数据，说明文字占整行。`get_sync_config` 不返回密码，表单留空表示沿用；保存时即使只改了间隔也不会清掉密码。

## 8. 已知限制

1. 同一首歌两端同时改，后同步的一方整条胜，另一方改动丢失（KeePass 同样如此）。
2. 两台同时 PUT，后写覆盖云端，但落败方的记录仍在本地，下次同步补回。
3. 听歌记录"清空"不跨端。
4. 失效曲目、禁用分 P 不同步。
5. 云端单文件，不做多版本历史，不做端到端加密（内容是公开曲目元数据）。
6. 安卓版押后；Rust 同步层与平台无关，后续可直接复用。

## 9. 实施状态

已完成：`times` / `orderAt` 写入与各删除路径的时间戳；`deleted.json`；合并纯函数；WebDAV 客户端（GET/PUT/MKCOL/PROPFIND）；元数据对比（ETag）与本地 mtime 脏判断；同步编排；4 个命令；后台循环（检查间隔、改动后延迟、空闲退避、30 分钟 120 次单设备限流、±15% 抖动）；退出前补同步（主窗 CloseRequested，默认关闭）；地址含目录与旧配置自动迁移；导出排除；导入后清空删除清单并刷新时间；`types/command-contract.d.ts` 与 `contract-fixtures.ts` 同步；设置页面板重排（三按钮一行、说明占整行、账号密码分行、退避/限流/退出开关）；无变化时跳过 PUT 并把云端 `revision`/`ETag` 写回配置。Windows 单机对真实坚果云已实测首推、拉取、删除墓碑、歌单增删、听歌记录计数、404 自重建、错误密码回显、导出排除、导入后回推。

未完成：双设备同时改动实机手测（仅单机 + 模拟对端）。

## 10. 没有界面时怎么验证

界面之外仍可用后台同步或直接编辑配置文件：`sync-config.json` 与 `favorites.json` 同目录（发布版为 `%APPDATA%\bili-music\sync-config.json`），可手写：

```json
{
  "version": 1,
  "url": "https://dav.jianguoyun.com/dav/bili-music-sync",
  "username": "坚果云账号邮箱",
  "password": "坚果云应用密码",
  "deviceId": "",
  "checkSeconds": 300,
  "debounceSeconds": 600,
  "backoffEnabled": true,
  "backoffFirstSeconds": 600,
  "backoffMaxSeconds": 1200,
  "throttleEnabled": true,
  "syncOnExit": false,
  "lastEtag": "",
  "revision": 0,
  "lastSyncAt": "",
  "lastCheckAt": "",
  "lastLocalMtime": "",
  "lastModified": "",
  "lastSize": 0,
  "lastError": ""
}
```

`checkSeconds` / `debounceSeconds` 取 0–3600，0 分别表示关闭自动检查 / 改动后立刻同步；退避两档取 60–86400，上限自动不小于第一档；`deviceId` 留空由程序首次同步时自动生成；`lastLocalMtime` 是上次同步时四个数据文件里最新的 mtime（毫秒），由程序维护；`lastError` 会写回最后一次失败原因（不含地址与密码）。

