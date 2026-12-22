# 云同步设计说明

## 1. 范围与分批规划

- **SY-1a（本批，纯数据层）**：修改时间字段（`times`）、每条目分数索引位置键（`positions`）、时间戳校验与 14 位旧格式规范化、`sync-meta.json`（混合时钟 `clock`、删除墓碑 `tombstones`、`lastSyncedAt`）、全部修改入口记录（含听歌记录单条删除与清空时间键）、纯函数合并与位置键算法（`src-tauri/src/library/sync/merge.rs`、`pos.rs`）、多文件分阶段提交与崩溃恢复（`src-tauri/src/storage.rs`）、备份导入刷新与差量墓碑语义。不联网、不新增依赖、不写界面与 IPC 命令；`merge.rs` 与 `pos.rs` 不依赖 Tauri、文件系统或桌面专有库，供后续 Android 复用。
- **SY-1b（传输与调度，已实现手动同步）**：WebDAV 客户端、同步配置与凭据存储、连接测试、手动拉取/合并/推断/清理/上传调度，向前端暴露只读状态与触发命令，并替换前端对时间戳的直接解析。
- **SY-2（自动同步）**：在已有手动同步和设置页基础上，增加自动调度、请求预算、错误退避和退出前补同步。界面接入使用第 14 节的 IPC 契约。

## 2. 数据模型、时间戳规范与每条目位置键

1. `favorites.json`、`playlists.json` 与 `play-history.json` 保持 `VERSION`（收藏与歌单为 1 或 2，播放历史为 1）不变，新增可选 `times`（时间键 → 毫秒 `u64`）与 `positions`（收藏与歌单的条目/歌单键 → 分数索引字符串 `pos`），空时不序列化。
2. 时间键格式：
   - 收藏：`fav/<entryKey>`、`fav/<entryKey>/@pos`
   - 歌单：`pl/<id>`、`pl/<id>/@name`、`pl/<id>/@source`、`pl/<id>/@link`、`pl/<id>/link/<linkId>/{seen,decision}/<entryKey>`、`pl/<id>/@pos`、`pl/<id>/item/<entryKey>`、`pl/<id>/item/<entryKey>/@pos`
   - 听歌记录：`hist/@clearedAt`（清空时间）；单条删除墓碑 `hist/video:<小写BV>`
   - 条目稳定键：`video:<小写BV>`、`collection:<id>`。
3. **时间戳校验与规范化（`parse_timestamp_ms` / `validate_ts_ms`）**：
   - 有效时间：13 位十进制毫秒，范围 `[2015-01-01T00:00:00Z, 2100-01-01T00:00:00Z)`（具名常量 `MIN_VALID_TS_MS = 1_420_070_400_000`、`MAX_VALID_TS_MS = 4_102_444_800_000`）；
   - 14 位 `YYYYMMDDHHmmss`：按 UTC+8 换算为毫秒并校范围，读取数据文件时在内存规范化为 13 位毫秒并在下次正常保存写回；
   - 其他格式或超范围值一律视为无效：不推高 `clock`、合并时视为最旧（永不胜出）、排序中置后。
4. **混合时钟**：每次写入修改时间或墓碑时取 `max(now_ms, valid_clock + 1)` 并写回 `sync-meta.json` 的 `clock`；合并远端状态后将 `clock` 推进至 `max(local_clock, max_timestamp_in_state(merged))`。即使对端设备时钟超前（如快 1 小时），同步后本机接下来的任何修改或删除仍会严格大于对端时间戳并胜出。
5. **每条目分数索引位置键（`pos.rs`）**：
   - 列表顺序固定按 `(pos, 条目键/歌单ID)` 升序写出，使界面显示与原本地行为完全一致；
   - **追加到末尾**（歌单加歌、新建歌单）：`pos_after(max_pos)`；
   - **插入到最前**（收藏单曲/合集）：`pos_before(min_pos)`；
   - **指定位置插入/拖拽排序**：只为被移动条目生成 `pos_between(prev, next)`，并仅更新被移动条目的 `@pos` 时间；
   - **批量导入**（B 站收藏夹导入、备份导入）：按原始顺序调用 `generate_initial_positions(n)` 依次分配递增 `pos`；
   - **长度阈值重排**：当新生成的 `pos.len() > MAX_POS_LEN`（32）时触发本地均匀重排，属于普通本地修改，为所有被改动的条目更新 `@pos` 时间；
   - **旧文件兼容**：缺少 `positions` 时，按现有数组顺序确定性调用 `generate_initial_positions(n)`，时间按存在时间兜底，任意设备上对同一旧文件生成完全相同的隐式位置。
6. 删除操作写入 `{key, at}` 到 `sync-meta.json` 的 `tombstones`，同时从 `times`（及 `positions`）中删除对应键（删除歌单时一并移除 `pl/<id>` 与所有 `pl/<id>/*` 时间键及位置键）。

## 3. 条目身份与跨类型不合并原则

- **合集条目（`collection:<id>`）与单视频条目（`video:<bvid>`）是两种不同的条目**，在键空间与合并流程中绝不做跨类型去重：
  - 单视频条目代表用户明确收藏或加入歌单的独立曲目；
  - 合集条目代表含多成员快照、独立刷新状态（`sourceStatus`）与来源 ID（`collectionId`）的合集引用；
  - 同一视频 BV 号完全可能同时以单曲形式和某个合集内成员（或锚点）形式共存于同一收藏或歌单中，各自独立增删、排序、播放与失效清理，互不覆盖。

## 4. 对称合并核心与独立前置/后置步骤

纯函数接口位于 `src-tauri/src/library/sync/merge.rs`：

1. **对称核心 `merge(a, b) -> SyncState`**：
   - **a. 对齐**：按稳定键对齐（`video:<小写BV>`、`collection:<id>`、歌单 `id`、播放历史小写 `bvid`）；
   - **b. 寄存器胜出**：每个时间键取有效时间较大者（无效时间视为 `0` 永不胜出）；时间相同时，将两侧对应值按递归键排序的规范化 JSON 字符串比较，取字典序较大者（消除本地优先偏差）；
   - **c. 墓碑判定**：若 `tombstone.at >= exist_time` 则删除条目并保留该墓碑；否则保留条目并丢弃该墓碑；
   - **d. 时间不变性**：合并过程中绝不修改任何时间戳；
   - **e. 每条目位置键**：每个条目/歌单的 `pos` 与其它字段一样按各自 `@pos` 时间键独立取较新者（同时间按规则 b），最终结果按 `(pos, 稳定键)` 升序排序输出；
   - **f. 听歌记录（`merge_history`）**：先用 `max(hist/<key> 墓碑时间, hist/@clearedAt)` 过滤两侧已删除/已清空的旧记录（`last_played_at <= delete_threshold`）；存活记录按小写 `bvid` 对齐，不整条替换：`count` 取最大值，`lastPlayedAt`、`title`、`lastCid`、`lastPage`、`lastPartName` 等字段跟随有效 `lastPlayedAt` 较大一方（同时间比较不含 `count` 的规范化 JSON）；输出按 `lastPlayedAt` 降序、`bvid` 升序排列；
   - 合并结果中不会出现重复稳定键或重复 `entryId`（同 `collection:<id>` 对齐二选一；不同稳定键若意外碰撞同一 `entryId` 则确定性消歧）。
   - **g. 关联来源与持久排除（8a-2）**：按 `pl/<id>/@link` 合并关联态（时间较大胜，同刻解除 `None` 优先，再按规范 JSON 决胜）；同 `linkId` 合并时 `lastRefreshedAt` 取有效时间戳最大值，`sourceTracks`（`seen/<key>`，同刻 `active` 胜）与 `trackDecisions`（`decision/<key>`，同刻 `excluded` 胜）均按并集逐键取最大且缺值不投票。合并后凡 `trackDecisions[k] == excluded` 的条目一律从歌单 `items` 与 `positions` 中过滤移除，避免另一台离线设备并发刷新复活已排除曲目；该排除记录保存在歌单内而非 `sync-meta.json` 墓碑中，不受 180 天墓碑清理影响，且不纳入 `infer_deletions`。

2. **删除推断 `infer_deletions(local, remote, last_synced_at)`（非对称前置步骤，核心外）**：
   - `last_synced_at` 为 `None`（从未同步过）或无效时不推断；
   - 对收藏、歌单及双端均存活歌单内的条目：某方条目存在时间 `<= lastSyncedAt`，且另一方没有该条目也没有对应墓碑时，视为另一方已删除，为其补充 `at = lastSyncedAt` 的墓碑。

3. **墓碑清理 `prune_tombstones(tombstones, now_ms, last_synced_at)`（独立后置步骤，核心外）**：
   - `last_synced_at` 为 `None` 或时间无效时不清理；
   - 仅移除同时满足 `at < now_ms - 180 天` 且 `at <= lastSyncedAt` 的墓碑。

## 5. 代数性质与前提条件

对称合并核心 `merge` 已通过固定随机种子 60 组合成数据与 3 设备收敛测试验证：

- **交换律**：`merge(A, B) == merge(B, A)`（无条件成立）
- **幂等性**：`merge(merge(A, A), merge(A, A)) == merge(A, A)`（无条件成立；无自冲突墓碑时直接满足 `merge(A, A) == A`）
- **吸收律**：`merge(merge(A, B), A) == merge(A, B)` 且 `merge(merge(A, B), B) == merge(A, B)`
- **结合律**：`merge(merge(A, B), C) == merge(A, merge(B, C))`（在正常因果历史下成立）

**已知精确理论边界与成立前提**：
1. 两端使用完全一致的规范化序列化与比较规则，严禁本地优先；
2. 清理步骤（`prune_tombstones`）与非对称删除推断（`infer_deletions`）绝不放入对称核心 `merge` 内；
3. 同 ID 歌单来自同一创建事件（共享 `createdAt`）；
4. 听歌记录的 `count` 在正常因果历史中随 `lastPlayedAt` 单调递增（若离线三端在清空线两侧人为构造出“旧记录比新记录播放次数更高”的非因果状态，跨 `hist/@clearedAt` 三方合并顺序可能影响最终 `count`）；
5. **`lastSyncedAt` 只能在远端上传成功后才更新（SY-1b 必须遵守）**：若先更新 `lastSyncedAt` 但上传失败，后续 `infer_deletions` 会误判未上传成功的新条目为远端已删除。

## 6. 备份导入与分阶段提交

- 导入备份恢复资料库时，在同一次 `StorageGuard` 临界区内：
  - 将备份中的条目与歌单字段刷新为新混合时钟时间，按备份顺序分配递增 `pos` 与 `@pos` 时间，并仅移除这些键的墓碑；
  - 对导入前存在但备份中没有的条目与歌单写入删除墓碑；
  - 与本次导入无关的其他墓碑保持原样。
- 多文件写入统一经 `storage::staged_commit_with_replacer` / `staged_commit`：先写并 `sync_all` 全部临时文件，再落盘带 SHA-256 校验和的 `.staged-commit.manifest`，随后逐个替换目标文件，最后删清单；启动阶段自动调用 `recover_staged_commit` 补完半截提交或清理无效残留，同时导入失败沿用 `.import-rollback-*` 完整回滚。

## 7. SY-1b 必须遵守的约定

以下约定已在 SY-1b 实现中落实（实现细节见第 8–13 节）：

1. 上传远端成功后才能写入新的 `lastSyncedAt`；失败保持旧值不变；
2. 合并结果写回本地 `favorites.json`、`playlists.json`、`play-history.json` 与 `sync-meta.json` 时，必须先更新 `clock >= max_timestamp_in_state(merged)`，并通过 `storage::staged_commit` 原子落盘；
3. 删除推断必须在 `merge` 之前以本机旧 `lastSyncedAt` 执行，墓碑清理只能在同步完成且已安全持新 `lastSyncedAt` 时执行；
4. 前端不得再直接用 `Number()` 或 `new Date()` 解析原始时间戳字符串；SY-1b 已统一改用 `ui/shared/timestamp.ts` 的规范化毫秒值，并在无效时间时显示 `—`（见第 13 节）。

## 8. 凭据存储接口

凭据存取定义在 `src-tauri/src/library/sync/credentials.rs`，由 `CredentialStore` trait 统一抽象：

```rust
pub(crate) trait CredentialStore: Send + Sync {
    fn get_password(&self, account: &str) -> Result<Option<String>, String>;
    fn set_password(&self, account: &str, password: &str) -> Result<(), String>;
    fn delete_password(&self, account: &str) -> Result<(), String>;
}
```

- **桌面端 `KeyringCredentialStore`**：使用 `keyring`，服务名固定为 `"bili-music-webdav"`；条目按“服务名 + 账号标识”区分，账号标识由 WebDAV 地址的主机名（带非默认端口时含端口）与用户名拼接而成，因此不同服务器、不同用户的密码互不覆盖。Windows 写入凭据管理器，macOS 写入系统钥匙串。读取到 `NoEntry` 视为未保存，删除不存在的条目视为成功。
- **测试用 `MemoryCredentialStore`**（`#[cfg(test)]`）：以 `Mutex<HashMap>` 在内存中模拟同一接口，测试不触碰系统钥匙串。
- **Android 端将来使用 Keystore 实现同一 `CredentialStore` 接口**，配置读取、连接测试与同步调度逻辑保持不变，不感知平台差异。
- 密码只经命令参数传入、经钥匙串读写：**不写入 `sync-config.json` 或任何数据目录文件，不进入日志与错误文案，不回传前端**。前端只能读到 `hasPassword` 布尔值；测试连接允许传入尚未保存的密码。清除凭据会同时删除钥匙串条目与 `sync-config.json`，不会删除远端同步文件。

## 9. 同步配置与导出备份排除

`sync-config.json`（`SYNC_CONFIG_FILE`）版本为 1，保存 `url`、`remoteDir`、`username`、`deviceId`、`accountId`、`remoteEtag`、`remoteLastModified`、`remoteSize`、`lastResult`（`idle` / `ok` / `error`）、`lastError`、`autoSync` 和 `checkIntervalMinutes`。旧配置缺少两个自动同步字段时分别采用 `true` 和 `10`，检查间隔仅接受 5、10、30 分钟。

- **地址与字段校验**：WebDAV 地址必须是 HTTPS（仅回环测试允许 `http://127.0.0.1` 等本机地址），拒绝内嵌用户名/密码、查询串与片段；远端目录拒绝 `.`、`..`、反斜杠与控制字符；用户名去除首尾空白后不得为空、不得含 `:` 或控制字符。
- **修改地址或用户名须重填密码**：钥匙串账号标识由主机与用户名组成，二者任一变化后旧条目不再匹配；保存时若未提供新密码，返回“请重新输入密码。”且不写配置。仅修改远端目录不需要重填密码。
- **账号变化重置同步基线**：同步账号标识 `accountId` 由完整地址、远端目录与用户名组成。标识变化时清空远端游标（`remoteEtag`、`remoteLastModified`、`remoteSize`），把 `sync-meta.json` 的 `lastSyncedAt` 重置为 `None`，避免把旧账号的远端状态当作本账号基线；本机 `deviceId` 沿用原值。
- **损坏配置报错不覆盖**：版本不是 1、`deviceId` 不是合法 UUID、字段无法反序列化（含未知字段）或 `accountId` 与当前地址/目录/用户名不一致时，读取返回“WebDAV 同步配置损坏或版本不受支持。”，保存流程同样中止，不会用默认值覆盖坏文件。
- **备份排除**：导出备份跳过 `sync-config.json*`、`bili-music-sync.json` 与 `sync-meta.json`；导入备份不会恢复这些运行时同步文件，因此备份中不含密码、远端游标或同步历史。

## 10. WebDAV 客户端

客户端封装在 `src-tauri/src/library/sync/webdav.rs`，基于 `reqwest`，使用 Basic Auth：

- **禁止跟随重定向**：构建客户端时设置 `redirect::Policy::none()`；任何 3xx 都按错误处理，返回“WebDAV 服务器返回重定向（HTTP 3xx）”，避免凭据被转发到其他主机。
- **超时**：连接超时 10 秒，单次请求总超时 60 秒。
- **响应体上限**：GET 与 PROPFIND 的响应体均以流式读取，先检查 `Content-Length`，再在逐块读取时累计校验，超过 8 MB 立即中止；PUT 的响应体也走同一上限。
- **PUT 条件**：
  - 远端已有 ETag：带 `If-Match: <etag>`；
  - 远端不存在（404）：先按目录层级 `MKCOL`，再带 `If-None-Match: *` 新建；
  - 远端存在但没有 ETag：不带条件头，直接覆盖。
  - 200/201/204 视为成功，412 作为“前置条件失败”交由调度重试。
- **MKCOL**：逐级创建远端目录；200/201/204 与 405（`Method Not Allowed`，视为目录已存在）都算成功。
- **PROPFIND**：`Depth: 0` 请求 `getetag`、`getcontentlength`、`getlastmodified`。连接测试请求目录，自动检查请求 `bili-music-sync.json`。404 表示请求的资源不存在，200/207 解析元数据。
- **XML 解析**：不依赖命名空间前缀与标签大小写——取标签名最后一个 `:` 之后的本地名并做大小写不敏感比较；ETag 值解码 HTML 实体。
- **错误脱敏**：错误文案只包含通用描述与 HTTP 状态码，不拼接响应体、完整 URL、用户名或密码；超时与连接失败分别给出固定文案。写入游标前还会剔除包含密码的 ETag / Last-Modified 值。

## 11. 同步文件格式

远端文件固定为 `bili-music-sync.json`（`REMOTE_SYNC_FILE`），内容由 `SyncBundle` 序列化：

```json
{
  "format": "bili-music-sync",
  "version": 1,
  "deviceId": "<上传设备 UUID>",
  "generatedAt": 0,
  "clock": 0,
  "favorites": {},
  "playlists": {},
  "history": {},
  "tombstones": []
}
```

- `favorites`、`playlists`、`history` 为当前快照的三份资料库内容（平铺），`tombstones` 为删除墓碑；`clock` 为本次合并后的混合时钟，`generatedAt` 为生成时的墙上毫秒。
- **编码上限 8 MB**：通过带计数的流式 writer 边序列化边检查，超限返回“同步文件超过 8 MB，无法传输。”。
- **解码上限 8 MB**：先检查字节长度，再校验 `format` 与 `version`，并要求内嵌的收藏、歌单与播放历史均为受支持版本；任一不符即报错，不接纳该远端文件。
- `states_equivalent` 用规范化 JSON 比较快照、对墓碑排序后比较，用于判断合并结果是否与远端完全一致。

## 12. 手动立即同步流程

`sync_now` 命令调用 `run::sync_at`，以静态 `SYNC_LOCK`（`tokio::sync::Mutex<()>`）互斥：使用 `try_lock`，已有同步在运行时立即返回“正在同步，请稍后再试。”，不排队。开始前在存储锁内读取 `sync-config.json`、从钥匙串取密码并构建客户端；未配置或密码缺失直接报错。

每轮同步最多执行 3 轮（`MAX_SYNC_ROUNDS`），流程为：

- **a. 拉取与解码**：GET 远端文件；404 视为空状态（clock 0），存在则解码 bundle，并记录远端是否有 ETag。
- **b. 合并并写回本地**：在存储锁内再次校验 `accountId` 未变化（否则返回“WebDAV 配置已更改，请重新同步。”）；读取三份本地资料库与 `sync-meta.json` 的墓碑，取旧 `lastSyncedAt`。有 ETag 时先按旧 `lastSyncedAt` 执行 `infer_deletions` 再 `merge`；无 ETag 时直接 `merge`。随后 `prune_tombstones`，把 `meta.clock` 推进到合并状态最大时间戳与远端 clock 的较大者，必要时保留 v1→v2 备份，并通过 `storage::staged_commit` 原子写入收藏、歌单、历史与同步元数据。**合并结果在此时已落盘；后续上传失败也保留该本地结果，旧 `lastSyncedAt` 不变。**
- **c. 内容等价则跳过 PUT**：远端文件存在且 `states_equivalent(merged, remote_state)` 为真时，不上传，直接复用本次 GET 得到的远端元数据。
- **d. 条件上传**：否则编码 bundle 并 PUT——远端有 ETag 用 `If-Match`，远端存在但无 ETag 用无条件 PUT，远端不存在则先 `MKCOL` 再用 `If-None-Match: *`。收到 412 则进入下一轮（重新 GET、重新合并），连续 3 轮冲突后返回“云端文件连续发生冲突，请重新同步。”。
- **e. 完成与游标更新**：再次校验账号未变化后，写入 `lastSyncedAt = Some(clock)`——这里的 `clock` 是本次合并快照的混合时钟（已推进到快照最大时间戳与远端 clock 的较大者），**不是墙上时间**；同时保存脱敏后的远端 ETag、Last-Modified、大小，置 `lastResult = ok` 并清空 `lastError`，与同步元数据一起原子提交。任一步失败时只把 `lastResult = error` 与 `lastError` 写回配置（账号未变化时），本地合并结果与旧 `lastSyncedAt` 均保留。

**404 或无 ETag 的删除推断特例**：远端文件不存在，或服务未返回 ETag（例如坚果云）时，跳过 `infer_deletions`，只应用显式墓碑，并保留旧 `lastSyncedAt` 供 `prune_tombstones` 使用。这两种情况都无法用旧版本的 ETag 条件更新，按旧基线推断可能误删对端刚新增的条目。已删除条目的墓碑在符合清理条件时会于 180 天后清除。离线超过 180 天的设备再次同步时，仍存于该设备上的已删除条目可能复活。远端有 ETag 时继续按旧 `lastSyncedAt` 执行删除推断。

## 13. 前端时间戳规范化

`ui/shared/timestamp.ts` 提供统一的时间戳解析与显示函数，规则与 Rust 侧 `parse_timestamp_ms` / `validate_ts_ms` 对齐：

- `parseTimestampMs`：接受 13 位毫秒或 14 位 `YYYYMMDDHHmmss`（按 UTC+8 换算），校验 `[2015-01-01, 2100-01-01)` 范围，非法值返回 `null`；
- `compareTimestampsDesc`：降序比较，无效时间排在最后；
- `formatLocalDateTime` / `formatLocalDate`：按本地时区格式化，无效时间显示 `—`。

SY-1b 已用该模块替换以下直接解析点：

- `ui/features/recent/recent-state.ts` 的排序比较与 `formatPlayedAt` 展示（2 处）；
- `ui/features/collections/components/CollectionToolbar.vue` 的合集日期；
- `ui/features/tracks/components/TrackRow.vue` 的日期列。

无效时间在列表排序中置后、在界面上显示 `—`，不再出现 `Invalid Date` 或把原始字符串直接交给 `new Date()` / `Number()`。

## 14. SY-2 自动同步与前端契约

启动 15 秒后执行首次远端检查，随后按所选间隔检查。比较同步文件的 ETag、Last-Modified 和大小，任一发生变化、游标全空、文件 404 且本地有资料，或本地存在未上传修改时，执行完整同步。本地修改以最后一次写入为准防抖 30 秒。手动同步持锁时跳过当轮自动检查。

网络及可重试错误按 1、2、4、8、16、30 分钟等待，成功后复位。401 或 403 会在本次运行中暂停自动同步，成功保存配置、修改自动同步设置或成功执行手动同步后恢复。GET、PUT、PROPFIND、MKCOL 各计一次尝试，复用 30 分钟滑动预算。达到 60 次时暂停自动请求，手动同步和连接测试仍可发请求，且计入同一预算。

| 命令 | 前端参数 | 成功返回 |
| --- | --- | --- |
| `get_sync_config`、`get_sync_status` | 无 | `SyncConfigView` |
| `save_sync_config` | `url`、`remoteDir`、`username` 为字符串，`password` 为可选字符串，`autoSync` 为可选布尔值，`checkIntervalMinutes` 为可选的 `5 \| 10 \| 30` | `SyncConfigView`。省略自动同步字段时沿用已有值，首次配置使用默认值。 |
| `set_sync_auto_settings` | `autoSync: boolean`、`checkIntervalMinutes: 5 \| 10 \| 30` | `SyncConfigView` |
| `clear_sync_credentials` | 无 | `SyncConfigView` |
| `test_sync_connection` | `url`、`remoteDir`、`username` 为字符串，`password` 为可选字符串 | `{ ok: boolean, message: string }` |
| `sync_now` | 无 | `{ downloaded, uploaded, favorites, playlists, history, lastSyncedAt }`，前两项为布尔值，其余为数字。 |

命令失败时以脱敏字符串拒绝。连接测试的 WebDAV 请求失败通过 `ok: false` 返回。

`SyncConfigView` 字段如下。

| 字段 | 类型与含义 |
| --- | --- |
| `url`、`remoteDir`、`username`、`deviceId` | 字符串 |
| `hasPassword`、`configured`、`autoSync` | 布尔值 |
| `checkIntervalMinutes` | `5 \| 10 \| 30` |
| `lastSyncedAt` | 上次完成同步的混合时钟毫秒数，或 `null` |
| `lastResult`、`lastError` | `idle \| ok \| error` 和脱敏错误字符串。认证暂停时错误文案为「账号或密码错误，自动同步已暂停」。 |
| `status` | `unconfigured \| synced \| syncing \| dirty \| error \| paused_auth` |
| `hasPendingChanges` | 本地有效 `clock` 是否大于 `lastSyncedAt`，后者为空时按 0 比较 |
| `nextCheckAt` | 下次自动检查或同步的 Unix 毫秒时间戳。未配置、关闭自动同步、认证暂停或预算暂停时为 `null`。 |

- 主窗在确认配置可用后订阅两个同步事件，订阅完成后用 `get_sync_status` 获取最新视图。清除凭据时取消订阅。侧栏在已配置时显示同步状态，可以点击立即同步。
- 主窗事件 `sync-status-changed` 的 payload 为 `{ view: SyncConfigView, libraryUpdated: boolean }`。仅当自动拉取改变了本地收藏、歌单或听歌记录时，`libraryUpdated` 为 `true`。前端刷新这三项资料，遇到资料库拖动排序、排序保存或打开的资料库、分 P、设置弹窗时，合并为一次刷新，等操作全部结束后执行。已在播放的曲目、队列和进度继续使用当前状态。
- 主窗事件 `sync-exit-notice` 的 payload 为 `{ active: boolean }`。已配置、启用自动同步且有待上传修改时，首次关闭主窗发出 `active: true`，显示「正在同步，最多 10 秒…」。任务完成、出错、超时或异常结束均发出 `active: false` 并关闭。期间再次关闭会立即放行。认证和预算暂停期间保留待上传修改，由后续同步处理。
- 迷你窗关闭继续恢复主窗。系统注销或关机时，待上传修改由下次启动检查补同步。
