# 存储层规则

## 收藏与歌单的按需 v2（C1）

`favorites.json` / `playlists.json` 分别支持 v1、v2；共用 `VERSION` 不变，播放状态的独立升级见下节。v1 只在内存转成 `LibraryEntry`，读取或无效操作不写回。每次真实修改按内容选择格式：没有合集写 v1 的原视频数组；含合集写 v2，歌单文件的所有 items 统一使用带类型条目。删除最后一个合集后可写回 v1，原保护备份仍保留。

- 曲目快照和播放历史可选的 musicMetadata 与视频 title、uploader 分开保存，随队列、收藏、歌单、备份及云同步传递，不升级格式版本。缺少署名的旧数据沿用本地身份识别，不联网补全。旧版可读取这类数据，回写时可能丢失署名。新版合并同 BV 的收藏或歌单条目时保留另一端已有的署名，删除前的署名不跨删除记录恢复。
- 视频条目：`{kind:"video",entryId:"video:<小写BV>",video:TrackSnapshot}`；v1 不保存 entryId，按 BV 推导。
- 合集条目：`{kind:"collection",entryId:<UUID>,collectionId,anchorBvid,title,thumbnailUrl,videoCount,addedAt,snapshot:{fetchedAt,items:TrackSnapshot[]},sourceStatus:"active"|"invalid"}`。
- 歌单可选来源字段 `source`：从 B 站公开收藏夹导入时保存 `{kind:"bili-fav",mediaId,url,importedAt}`；手动新建或旧版歌单不含该字段。`playlists.json` 版本号不变，旧文件照常读取，无 `source` 的歌单行为不变；改名、加歌、删歌、排序与备份导出/导入均保留 `source`。注意：v1.1.0 能读取含 `source` 的文件，但回写时会丢掉这个字段。
- 歌单可选关联来源字段 `linkedSource`（8a-2）：关联 B 站收藏夹（公开/私密）、UP 主合集/系列或稍后再看时保存 `{linkId,kind,mediaId?,targetMid?,collectionId?,accountMid?,isPrivate,url?,sourceTitle?,linkedAt,lastRefreshedAt?,sourceTracks?,trackDecisions?}`，空时省略序列化；不含合集条目时继续写 v1，旧客户端可忽略该字段并当作普通歌单读取（回写可能丢失关联信息）。仅完整且可信的来源快照才允许标记 `sourceTracks` 为 `removed`；用户主动移除记录持久 `trackDecisions="excluded"`，手动加入记录 `manual`，同步与合并规则见[云同步设计说明](design/sync.md)。备份导入 `prepare_sync_import` 保留 `linkedSource` 并按导入时钟重建 `@link`、`seen`、`decision` 时间键。
- 去重键分别为 `video:<小写BV>` / `collection:<id>`；同一视频单独存在与出现在合集快照中互不影响。合集在收藏与每个歌单中独立保存 entryId、加入时间和最近完整快照，不新增独立快照文件。
- 快照须非空、成员 BV 有效且不重复、计数一致。刷新只替换相同合集 id 的存活 entryId，保留原加入时间；删除后重加取得新 UUID，旧结果不能恢复原引用。合集缩减为一个视频仍可更新。

第一次把现有 v1 文件写成 v2 前，在同一次存储锁中逐字节备份为同目录的 `favorites.v1.bak.json` / `playlists.v1.bak.json`。使用 create-new 与同步写入，已有有效 v1 备份不覆盖；不存在原文件时不伪造保护备份。创建、读取或校验备份失败均停止升级，原文件不写入。已有残缺文件不能冒充备份，目录及符号链接不作为有效备份文件。随后仍走既有原子写入。

ZIP 继续使用原白名单和容器：导出与导入共用同一份文件白名单，保护备份、写入残留和可重新获取的缓存都不导出；导入先完整预检 v1/v2，写入含合集的 v2 前同样保护现有 v1。v1 与含合集 v2 保留输入原始字节；没有合集的 v2 在导入时按需降为 v1。写入失败沿用既有整体回滚，已创建的保护备份保留。旧程序（对照 `9bc3ec8`）读取 v2 会报版本或结构错误，读取失败使写操作退出；升级前应先导出备份，不承诺旧版直接读取新资料库。

打开合集先显示当前引用的快照并显式刷新，使用 V2 独立无 cookie、8 秒详情客户端。同 id 的前端并发请求共享一个 Promise；首屏强制绕过旧内存缓存，后续分页使用本次完整内存列表。不轮询全库、不自动换成员探测；风控直接报错。成员失效、详情缺失旧合集或网络失败只表示「来源无法校验」，保留快照与日期，用户可明确选择另一快照成员重试；详情接口不能证明合集整体删除时不持久标失效。已有明确的 invalid 状态显示「合集来源已失效」，仍保留可逐个尝试播放的成员。

刷新不改变既有播放队列；C2 整体播放资料库包含合集父条目，从展开视图播放仍使用普通 BV 列表。AI 偏好与失效视频清理只读取普通视频，不把合集锚点当成独立资料库视频。

## 播放状态的按需 v2（C2）

`playback-state.json` 仅在 queue 含合集父条目时写 v2；否则写原 v1 字段，不保存 entryId 或 traversal。v1 读取不写回。v2 的 collection 保存独立完整快照、memberIndex、剩余成员、配额计数、已计数音频身份和历史回放成员；traversal 保存顶层随机轮次、entryId/BV/CID 历史、分P轮次及随机/循环模式。恢复冻结列表与游标，不为恢复请求新列表。

首次从 v1 升为 v2 前复用存储锁、backup_before_v2 与原子写入，创建 `playback-state.v1.bak.json`；有效备份不覆盖，备份失败原文件不动。不存在原 v1 时不伪造备份。导入先验证完整快照、游标和历史身份，复用备份与整体失败回滚；导出仍使用现有 ZIP 白名单，不包含保护备份。旧程序无法恢复 v2 播放状态；库文件及独立播放历史格式不因此改变。

## 本地播放进度

`playback-progress.json` 与资料库 JSON 位于同一数据目录。开发版使用项目根目录下的 `.local-data/`，发布版使用平台用户数据目录下的 `bili-music/`。进度文件及损坏副本只存本机，排除在备份 ZIP 的导入和导出之外，也不参与云同步。既有的队列启动恢复仍使用 `playback-state.json`。

文件的版本为 1，按规范化小写 BV 保存最后播放的分 P、CID、更新时间和各分 P 的位置、时长与更新时间。每个 BV 最多保留 50 个分 P，全局最多保留 500 个 BV。超限时淘汰最久未更新的记录。更新在同一存储锁内读、改、写，复用单文件原子替换。

读取到已知版本的损坏内容时，先将原始字节保存到同目录的 `playback-progress.json.corrupt-<SHA256>.backup` 并校验，再隔离活动文件，以空记录继续。备份失败或遇到更高版本时保留原文件，播放仍可继续。日志仅记录故障类别。

默认记忆至少 10 分钟的视频和多 P 视频。关闭记忆时保留已记忆的记录。清除或关闭后，启动恢复仍可使用原队列快照中的位置。

## 安卓播放进程的文件

安卓上播放在独立进程里跑，和界面同时活着，而 `StorageGuard` 只管得住一个进程，所以每个文件只由一个进程写。下面三个文件和资料库放在同一目录，只存本机，不进备份，也不参与云同步；电脑版没有这些文件。

| 文件 | 由谁写 | 内容 |
| --- | --- | --- |
| `playback-service.json` | 播放进程 | 队列、随机和循环、当前位置，以及还没追加进日志的记录。被系统杀掉后靠它恢复，恢复后停在暂停 |
| `playback-journal.jsonl` | 播放进程 | 一行一条变化：播放次数、进度、失效歌曲，带连续递增的 `seq` |
| `playback-journal-merged.json` | 界面进程 | 已经并进资料库的最大 `seq` |

- 播放进程对资料库文件只读。界面打开后把 `seq` 更大的记录并进播放历史、进度和失效列表，并在同一次 `staged_commit` 里推进游标，中途崩溃不会重复计数。日志由播放进程下次启动时按游标删掉已合并的部分。
- 保存时先写快照（含待追加记录），再追加日志；中途被杀，下次启动按 `seq` 补写一次。
- `playback-service.json` 的 `frozenAt` 记着上次发现播放中被系统冻结的时间，旧文件没有这一项。界面据此提示，是否提示过记在界面自己的 `localStorage`。
- 文件损坏时改名为 `<原文件名>.corrupt-<毫秒>.backup` 保留，再从能确认的内容继续，并在界面提示。游标损坏时无法判断旧记录是否已计数，一律跳过，宁可少记也不重复记。

### 登录凭据

登录凭据存在应用私有目录的 `no_backup/account.bin`，不在资料目录里，也不进备份、云同步和系统云备份。内容用 AES-256-GCM 加密，密钥在 Android Keystore 里，拿不出这台设备；文件格式是 12 字节 IV 加密文，明文是电脑版存进钥匙串的同一份 JSON。

只由界面进程写，先写临时文件再改名，读的一方不会看到半个文件；播放进程可以用 `AccountVault.read` 只读，现在还没有用到。读不出来时按游客启动并提示重新登录，不自动删除。退出登录会删掉文件和密钥。

## 全局锁与令牌

`src-tauri/src/storage.rs` 使用进程内唯一的 `Mutex<()>` 串行化数据根目录文件操作。它不协调不同应用进程（安卓靠[文件分工](#安卓播放进程的文件)避免冲突），也不把多个文件变成文件系统级原子事务。

最外层存储入口调用 `lock_storage()`，取得 `StorageGuard` 后向下传递引用。守卫不可 `Send`、不可 `Clone`，字段私有，只能由加锁函数创建。同一线程重复加锁立即返回错误，debug 和 release 都生效。锁中毒时通过 `PoisonError::into_inner` 恢复使用，不新增界面提示。

`library::read_json_or_default` 和 `library::write_json_atomic` 要求 `&StorageGuard`。内部读写、迁移和路径辅助函数接收同一个令牌，不再自行加锁。测试调用 `_at` 等路径入口时，在最外层取得令牌并传入；线程局部测试目录覆盖只存在于 `cfg(test)`。

全局锁替代原来的 `DISABLED_PAGES_FILE_LOCK`、`UNAVAILABLE_TRACKS_FILE_LOCK`、`LOUDNESS_FILE_LOCK` 和 `VIDEO_PAGES_CACHE_WRITE_LOCK`。任务级 busy 标志继续保留。

## 覆盖范围与入口

覆盖收藏、歌单、搜索历史、播放历史、播放状态、失效曲目与 purge、禁用分P、快捷键、响度记录、AI 配置、推荐结果、歌词偏移、歌词绑定、分P缓存、背景图片副本，以及备份导入和导出涉及的根目录文件。

- 同步资料库命令在入口取得锁，覆盖读取、修改、写回的完整区间。
- AI 配置读写和推荐保存各自在存储入口加锁。联网调用只在同步读取配置时短暂取得锁，网络阶段不持锁。
- 歌词偏移、绑定与分P缓存入口加锁。自动匹配只在请求仍有效且绑定与偏移未变时提交。手选绑定或已校准的重匹配只给候选，显式选择才改绑定。绑定文件可选 rejected 按 BV 和 CID 保存否决的来源歌曲 ID，重新选中只解除对应 ID。可选 automatic 随同一绑定保存[录音关系和时间轴倍率](contract.md#歌词匹配结果)，每次改绑同时更新 `revisions`，即使重新选择同一首也使旧的自动校准失效。旧版来源为 none 的空绑定无法区分低置信度与真未命中，读取时忽略。
- `lyrics-offsets.json` 保留 v1 数字 `offsets`，新增可选 `modes`。旧非零值读取时视为 `manual`，下次保存时一并写入显式标记。手动归零保留 `manual`，恢复原始时间轴写 `original`，恢复自动清除两项。旧备份仍可导入。
- 自动结果只写入 `lyrics/alignment-摘要.json`，随歌词缓存清理，不进入备份。摘要覆盖 BV、CID、歌词来源和内容、歌曲与绑定修订、版本倍率、时长、账号及字幕语言和类型。计算前和提交时复核当前账号、绑定及手动状态。字幕地址和正文只在内存缓存，切换账号时清空。
- 本机 `localStorage` 的 `bilibili-music.lyrics-source:<BV>:<CID>` 保存每个分 P 的手动显示来源（`music`、`human:<语言>` 或 `ai:<语言>`）。恢复自动选择只删除当前分 P 的记录。旧的全局 `subtitle-language` 和 `subtitle-language-track` 不再读写。只使用当前账号可用的来源，不存字幕正文、地址或身份信息，不进入备份和同步。
- 本机 `localStorage` 的 `bilibili-music.danmaku` 保存弹幕开关和歌词页、视频里各自的设置，不进入备份；逐项校验，坏的一项用默认值。
- 歌词缓存保留 vkeys 原编号，LRCLIB 使用 lrclib-数字编号。旧版 JSON 首次读取时补写 lines，保留原时间。同步和纯文本歌词缓存 30 天，明确无歌词缓存 7 天。来源搜索结果仅缓存在内存，命中 1 小时，明确无结果 7 天。请求出错不缓存。AI 只缓存按视频和分 P 提取的曲名、歌手和版本，随歌词缓存清除。
- 背景图片读取为锁内内存快照；解码、缩放和 JPEG 压缩在释放锁后执行。保存副本在同一次持锁区间内先复制、再删除旧副本，来源可以是现有副本。
- 快捷键写入释放存储锁后才调用系统快捷键重载，避免重载读取配置时重入。
- purge 在同一令牌下处理收藏、歌单和失效标记，保留原执行顺序和失败边界：第二个文件写入失败时，第一个文件的更新不回滚。

## 云同步时间记录、元数据与多文件分阶段提交（SY-1a）

- `favorites.json`、`playlists.json` 与 `play-history.json` 的 `VERSION` 不变（收藏与歌单仍按内容选择 1 或 2），新增可选字段并在为空时省略序列化：
  - `times: Record<string, number>`：键 → 毫秒级混合时钟时间戳（收藏、歌单及播放历史均支持）；
  - `positions: Record<string, string>`（收藏与歌单）：条目或歌单键 → 分数索引位置键 `pos`（可按字典序比较的 ASCII 字符串）；列表按 `(pos, 条目键/歌单ID)` 排序写出。
- 时间键与位置键规范：
  - 收藏：`fav/<条目键>`（存在/内容）、`fav/<条目键>/@pos`（位置键时间）；`positions` 键为 `<条目键>`；
  - 歌单：`pl/<id>`（存在）、`pl/<id>/@name`（名称）、`pl/<id>/@source`（来源）、`pl/<id>/@pos`（歌单位置键时间）、`pl/<id>/item/<条目键>`（歌单内条目）、`pl/<id>/item/<条目键>/@pos`（歌单内条目位置键时间）；`positions` 键为 `pl/<id>` 与 `pl/<id>/item/<条目键>`；
  - 听歌记录：`hist/@clearedAt`（清空播放历史时间键）；单条删除写墓碑 `hist/video:<小写BV>`；
  - 条目键沿用现有稳定键：`video:<小写BV>`、`collection:<id>`（二者为不同类型条目，不做跨类型去重）。
- 时间戳校验与规范化：
  - 有效时间：13 位十进制毫秒，范围 `[2015-01-01, 2100-01-01)`（具名常量 `MIN_VALID_TS_MS` / `MAX_VALID_TS_MS`）；
  - 可识别旧格式：14 位 `YYYYMMDDHHmmss` 按 UTC+8 换算为毫秒并在读取时规范化（于下次正常保存写回）；
  - 其他一切超范围或非数字字符串均视为无效时间：在合并中视为最旧（永不胜出）、在排序中置后、不得推高 `clock`。
- 兼容与降级影响：
  - 旧文件无 `times` / `positions` 时，存在键按条目的 `addedAt` / `createdAt` 兜底，`@name` / `@source` 按歌单 `createdAt` 兜底，位置键按现有数组顺序确定性生成（`@pos` 时间按存在时间兜底）；
  - **v1.1.0 能正常读取含 `times` / `positions` 的新文件，但回写时会丢掉这些字段**。降级使用后再升级时，这些条目的修改时间将退回到 `addedAt` / `createdAt`，位置键将按数组顺序重新生成。
- `sync-meta.json`：保存 `{version: 1, clock: number, lastSyncedAt?: number, tombstones: [{key, at}]}`，用于混合时钟单调递增、删除墓碑与上次同步时间锚点。**`sync-meta.json` 不进备份导出 ZIP，也不参与备份直接导入。**
- 多文件分阶段提交与崩溃恢复（`storage.rs`）：
  1. 先把所有待写文件写为同目录 `*.stage-tmp-*` 并 `sync_all()`；
  2. 写入 `.staged-commit.manifest`（目标文件名、临时文件名、SHA-256 哈希）并 `sync_all()` 后原子重命名落盘；
  3. 逐个替换目标文件，全部完成后删除清单；替换报错时立即清理清单和临时文件，不留到下次启动再补完；
  4. 应用启动持锁时调用 `recover_staged_commit`：若清单仍在且临时文件均通过 SHA-256 校验，则补完剩余替换并删清单；若临时文件已全部替换完毕，直接删清单；若无清单则清理残留临时文件。任何情况都不会用空数据或校验失败的数据覆盖现有文件。
- 备份导入语义（同一次存储锁临界区内与分阶段提交一起完成）：
  - 导入 `favorites.json`、`playlists.json` 或 `play-history.json` 时，把备份中的每个条目与歌单字段刷新为新的混合时钟时间，按备份顺序分配递增 `pos` 与 `@pos` 时间，并仅移除这些键对应的墓碑；
  - 对导入前存在、备份中没有的条目与歌单写入删除墓碑；
  - 与导入无关的其他墓碑保持不变；失败时整批回滚（含 `sync-meta.json`）。

## 持锁禁止事项

持锁期间禁止 `.await`、网络请求、文件选择对话框、响度分析、图片解码与压缩、ZIP 压缩与解压。只在锁内进行必要的文件读写、JSON 处理和回滚。

导出流程：文件选择在锁外；持锁将根目录文件读入内存快照并移除 AI key；释放锁后压缩，先写同目录临时文件再替换所选 ZIP，失败时原有备份不变。收藏和歌单来自同一个存储快照。

导入流程：在锁外解压、检查条目与大小，并用各领域现有类型反序列化、校验版本。任何校验失败都不开始写入。持锁后处理需要补 key 的 AI 配置；全部通过后保存回滚快照、写入全部文件，失败时仍在同一次持锁区间内回滚。界面从选择文件起暂停保存播放状态，成功后刷新页面，避免旧队列覆盖导入结果；取消或失败后恢复保存。

写入先完成同目录临时文件（`atomic_temp_path`）并同步，再直接重命名覆盖目标，任何时刻目标都是完整的旧文件或新文件；失败时删除临时文件。只有确认文件不存在才读作默认值，其他读取错误照常返回。普通文件和本身带 `api_key` 的 AI 配置保持备份原始字节，不重新序列化。JSON 写入与原始字节导入共用文件写入和替换实现；缓存与带令牌的 JSON 入口共用同一份 JSON 实现。

## AI key 与导入校验

导出不包含 `api_key`。导入缺少该字段时，在持锁区间读取本机 key、补全、重新序列化并校验补全后的配置；通过后才写任何文件。补全或校验失败时磁盘不变。

本机配置不存在时补入空 key；读取失败或 JSON 损坏时沿用原错误并拒绝导入；合法 JSON 缺少字符串 key 时沿用空 key 回退。本机配置本身不另做领域结构或版本校验。

领域校验复用原有反序列化类型与版本规则，不回显无效文件内容。新增无效数据错误只包含白名单文件名，并经 `safe_error` 返回。背景图片不做图像解码校验。

保留现有回滚语义：回滚不完整时报告失败文件与快照位置并保留快照；回滚成功但快照清理失败时报告清理失败。加锁不增加跨文件事务或 panic 自动回滚。

## 明确例外

音频缓存 `cache/audio` 保留 `AUDIO_CACHE_INDEX_LOCK` 和 `cache_busy`。`audio_cache.rs` 仅通过别名接到 `read_json_or_default_without_storage_lock`、`write_json_atomic_without_storage_lock`；这两个入口的名字只能出现在 `storage.rs` 和 `audio_cache.rs`。

Q-2 的音频缓存/响度测量用 `BV:CID:音轨ID` 区分实际 AAC 轨，旧项保留但不复用。缓存 version 1 索引的可选 `qualityMemos` 保存 `BV:CID:请求档位 → {audioId, recordedAt}`，有效期7天；损坏备忘视为缺失，清空缓存同时清空备忘。写入复用既有索引原子写入，并与当前 resolve 身份互斥；完整规则见 [音质设计](design/audio-quality.md)。

直接文件 I/O 的生产例外按文件与函数固定，不能使用通配符：

| 文件 | 函数 | 原因 |
| --- | --- | --- |
| `audio_cache.rs` | `finish_download_at` | 音频缓存文件落盘，使用缓存索引锁 |
| `audio_cache.rs` | `delete_items_at` | 缓存淘汰 |
| `audio_cache.rs` | `remove_part_file` | 缓存下载残留清理 |
| `audio_cache.rs` | `cache_track_audio` | 联网写入缓存子目录 |
| `audio_cache.rs` | `clear_cache_at` | 清空缓存子目录 |
| `lyrics.rs` | `clear_lyrics_cache` | 清空歌词缓存子目录 |
| `loudness.rs` | `local_audio_source` | 响度分析读取音频缓存 |
| `proxy.rs` | `proxy_local_audio`、`open_detached_local_stream` | 播放核心读取本地音频缓存，并为播放中的私有缓存保留句柄 |
| `http.rs` | `read_roots` | 只读安卓系统自带的根证书，不属于应用数据 |
| `playback_android.rs` | `debug_port` | 调试包读取本机假服务的端口，正式包没有 |
| `account/mod.rs` | `debug_base` | 同上，登录用 |
| `search.rs` | `read_netscape_cookies` | 外部 cookie 文件，不属于应用数据 |
| `library/backup.rs` | `export_to_path` | 锁外写出并替换用户选择的 ZIP 文件 |
| `diagnostics.rs` | `append_at`、`report_at`、`export_diagnostics` | `logs/` 子目录的运行日志与用户选择的诊断输出文件，自有锁；备份只导出根目录文件，不含日志 |
| `library/backup.rs` | `import_data_blocking` | 锁外打开用户选择的 ZIP 输入文件 |

测试模块中的临时文件准备、故障注入与结果读取不受生产 I/O 棘轮限制。

## 守卫与回归测试

存储 I/O 棘轮复用去注释词法器，扫描 `src-tauri/src` 所有 Rust 文件，禁止存储模块外直接使用规定的文件读写 API，只有上述明确例外可以通过。它是源码棘轮，不是完整 AST 分析；别名和其它文件 API 不属于该文本守卫的检测范围。无锁 JSON 入口另有使用范围守卫。

并发测试使用线程局部钩子和通道闸门，不靠 sleep 构造交错。等待“写入尚未完成”的否定断言使用 200ms 超时。覆盖两个歌词偏移 key、导入与播放历史写入、失败回滚与并发写入、导出快照与 purge。临时取消全局互斥后四项均失败，恢复后通过。

导入测试覆盖白名单每种 JSON 的错误结构和不支持版本、AI 缺必需字段、补 key 后校验失败、原始字节保留、有效备份往返，以及原有回滚故障边界。重入检测和中毒后恢复读写也有测试。
