# 云同步设计说明

## 1. 范围与分批规划

- **SY-1a（本批，纯数据层）**：修改时间字段（`times`）、每条目分数索引位置键（`positions`）、时间戳校验与 14 位旧格式规范化、`sync-meta.json`（混合时钟 `clock`、删除墓碑 `tombstones`、`lastSyncedAt`）、全部修改入口记录（含听歌记录单条删除与清空时间键）、纯函数合并与位置键算法（`src-tauri/src/library/sync/merge.rs`、`pos.rs`）、多文件分阶段提交与崩溃恢复（`src-tauri/src/storage.rs`）、备份导入刷新与差量墓碑语义。不联网、不新增依赖、不写界面与 IPC 命令；`merge.rs` 与 `pos.rs` 不依赖 Tauri、文件系统或桌面专有库，供后续 Android 复用。
- **SY-1b（下一批，传输与调度）**：WebDAV 客户端、同步配置与凭据存储、连接测试、拉取/合并/推断/清理/上传调度与退出补同步，向前端暴露只读状态/触发命令，并替换前端对时间戳的直接解析。
- **SY-2（界面批）**：设置页云同步表单、同步状态提示、手动同步按钮与错误反馈。

## 2. 数据模型、时间戳规范与每条目位置键

1. `favorites.json`、`playlists.json` 与 `play-history.json` 保持 `VERSION`（收藏与歌单为 1 或 2，播放历史为 1）不变，新增可选 `times`（时间键 → 毫秒 `u64`）与 `positions`（收藏与歌单的条目/歌单键 → 分数索引字符串 `pos`），空时不序列化。
2. 时间键格式：
   - 收藏：`fav/<entryKey>`、`fav/<entryKey>/@pos`
   - 歌单：`pl/<id>`、`pl/<id>/@name`、`pl/<id>/@source`、`pl/<id>/@pos`、`pl/<id>/item/<entryKey>`、`pl/<id>/item/<entryKey>/@pos`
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

1. 上传远端成功后才能写入新的 `lastSyncedAt`；失败保持旧值不变；
2. 合并结果写回本地 `favorites.json`、`playlists.json`、`play-history.json` 与 `sync-meta.json` 时，必须先更新 `clock >= max_timestamp_in_state(merged)`，并通过 `storage::staged_commit` 原子落盘；
3. 删除推断必须在 `merge` 之前以本机旧 `lastSyncedAt` 执行，墓碑清理只能在同步完成且已安全持新 `lastSyncedAt` 时执行；
4. 前端不得再直接用 `Number()` 或 `new Date()` 解析原始时间戳字符串（本次审计发现的 4 处：`ui/features/recent/recent-state.ts:13`、`ui/features/recent/recent-state.ts:20`、`ui/features/collections/components/CollectionToolbar.vue:6`、`ui/features/tracks/components/TrackRow.vue:9`），须在 SY-1b 统一使用规范化后的毫秒值并在无效时间时显示 `—`。
