# 前后端命令与事件契约

## 文件与边界

| 文件 | 内容 |
| --- | --- |
| `types/command-contract.d.ts` | 命令的参数、结果和 DTO，完整命令签名看这里的 `CommandMap` |
| `types/event-contract.d.ts`、`types/tauri.d.ts` | 事件载荷；接到 `window.__TAURI__` |
| `tests/fixtures/contract/` | 由真实 Rust DTO 生成的输出样例，以及手写的输入样例 |
| `types/contract-fixtures.ts` | 编译期检查样例赋值、命令结果和类型反例 |
| `src-tauri/src/contract_tests.rs`、`tests/command-contract.test.ts` | Rust 序列化检查；注册、映射和前端调用是否一致 |

本文只写类型里看不出来的语义和限制。

## JSON 类型规则

1. 命令顶层参数使用 Tauri 默认 camelCase。DTO 内部字段只遵循自身 serde，不自动递归改名。
2. 输出 Option 默认声明为 `字段: T | null`，显式跳过 None 的字段声明为 `字段?: T`。输入 Option 可以缺省，声明为 `字段?: T | null`。输入、输出方向不同的类型分别声明。
3. unit 输出为 null；Result 的成功类型是 T，不是 `{ Ok: T }`。Promise 的类型不描述 reject 载荷。
4. 整数的 JSON 表示是 number；Map 是 Record，BTreeSet 是数组。number 不保证整数性或 u64 精度范围，Rust 仍负责验证。
5. Rust String 保持 string，不把取流方式、歌词状态、AI 接口规范擅自收窄为业务联合类型。
6. invoke 只能使用 CommandMap 的键。无参数/只有可选参数的命令允许省略参数对象；必填参数有负向类型用例。
7. DTO 只声明真实字段，不为消除诊断补字段。

### 资料库条目

`list_favorites`、`FavoriteToggleResult.items`、`reorder_favorite` 与 `Playlist.items` 使用 `LibraryEntry` 联合：`kind=video` 携带 entryId 与原 video 快照；`kind=collection` 携带 entryId、合集摘要、完整 snapshot 与 sourceStatus。kind/sourceStatus 的字面量来自真实 Rust enum，未收窄原 Rust String 字段。取流命令不变。

RankingTrack、TrackSnapshot、TrackSnapshotInput、PlayHistoryItem 和 LyricsOptions 可携带 `musicMetadata: { title: string, artist: string }`。缺省时省略该字段。仅平台音乐署名使用此字段，普通 UP 主和 AI 推荐不作为明确署名。自动匹配仍核对视频版本、器乐标记和时长，多分 P 不套用整条视频的署名。

视频详情和分 P 缓存可携带单 P 唯一 BGM 的 `musicMetadata`，只有曲名。BV、CID 相同且时长和标题能佐证时，用来补充曲名，不覆盖已有署名或绑定，不用于翻唱、现场、片段等版本。

合集输入必须带完整的 LibraryCollection。更新和删除用 entryId 加可选的 playlistId 定位，更新返回 false 表示引用已经移除。批量拆分返回 playlists、added、duplicates，一次原子写入。`get_collection_page` 刷新首屏时带完整 snapshot，分页和缓存返回的 snapshot 可以为 null。

`purge_unavailable_tracks` 的 `bvids` 必填，传确认框列出的 BV 号。`clearedMarks` 只计本次实际清除的标记。范围见[存储规则](storage.md#覆盖范围与入口)。

### 撤销、播放记录与缓存标记

- `restore_favorites`、`restore_playlist_items` 接收 `RestoredEntry[]`：`{ index, entry }`，`entry` 是移除前的完整条目，`index` 是它原来的位置。Rust 重新校验条目，按位置从前往后插回，保留原来的添加时间，已经在里面的跳过；关联歌单同时取消「手动排除」。
- `delete_play_history` 按 BV 删除并写同步墓碑，返回剩下的记录；`restore_play_history` 按原来的播放时间放回，期间又播放过的保留新记录。
- `clear_search_history` 返回清掉的记录，配合 `restore_search_history` 撤销；下拉里的搜索历史用 `restore_search_state_history`。放回时和之后新搜的合并，仍按时间排序。
- `list_cached_bvids` 返回本机有完整缓存文件的 BV 号，只读：不建目录、不清理索引、不更新访问时间；账号专属的缓存只对同一账号返回。
- `RankingTrack` 可带 `pubdate`（秒），取自榜单、新歌、相关视频和关注动态的已有响应，没有就省略。

### 歌词匹配结果

`resolve_lyrics` 的成功响应均携带 `matchInfo`，包括未命中、跳过和待确认的结果。Rust 的 `lyrics::match_info::MatchInfo` 对应 TS 的 `CommandContract.LyricMatchInfo`。旧响应仍可按 `ResolveOutcome` 读取。

| 字段 | 含义与缺省值 |
|---|---|
| `identity.state` | `confirmed` 已确定，`pending` 有最佳候选但未采用，`unknown` 未知（默认）。仅 `pending` 必须携带 `identity.bestCandidate`，结构为现有 `Candidate`。确认时可使用其 `song_id`。 |
| `recording` | `sameRecording` 同一录音。翻唱、现场、变速等特殊版本复用原曲歌词时为 `originalSong`。无法判断时为 `unknown`（默认）。 |
| `sync` | `word` 逐字，`line` 逐行，`plain` 无时间轴，`unknown` 未知（默认）。 |
| `timeScale` 与顶层 `offset_ms` | 倍率默认 1，偏移沿用旧毫秒值。显示时刻（秒）为 `原时间戳 × timeScale + offset_ms / 1000`，正偏移使歌词延后。两项可同时生效。 |
| `timelineSource` | `original` 原始，`version` 版本倍率，`subtitle` 字幕自动校准，`manual` 手动。解析歌词先返回未叠加字幕修正的时间轴，成功校准后更新显示模型。旧响应缺少本字段时兼容原有手动标志及非零偏移。 |
| `userCalibrated`、`originalTiming` | 前者表示手动偏移（包括 0），后者表示锁定未校准的版本时间轴。两者默认 false，任一为真都禁止自动校准。 |
| `versionTags` | 版本标签数组，如 `live`、`cover`、`aiCover`、`speedChanged`、`korean`、`english`、`mv`，默认空数组。 |
| `source` | 歌词来源为开放字符串，支持 `vkeys`（QQ 音乐，名字沿用最早的转发服务）、`lrclib`、`netease`、`import` 和后续新增来源。未知时为 null。备份恢复沿用原绑定来源。 |
| `evidence` | 依据数组可包含 `platformMetadata`、`title`、`lexicon`、`ai`、`manualBinding`，默认空数组。 |

歌词来源同时查询：

- **QQ 音乐**：直接查公开接口，搜索未返回正常列表时换另一个较慢的接口。直连明确受限时立即停止，不改用转发服务。落月 API 转发同样的数据，编号相同，多出逐字时间。直连成功后最多等落月 1 秒。落月受限时保留直连结果，只有直连也失败时才报告落月受限。落月连不上或受限后，30 分钟内只用直连。QQ 音乐自己的逐字歌词是加密的，不解密。
- **网易云音乐**：部分歌有逐字时间。翻唱很多，不参与裸曲名的歧义判断。它拒绝请求时不影响其他来源。
- **LRCLIB**：先到时多等 1 秒，看其他来源是否也到了。

同一首歌有多份歌词时，依次比较分句是否正常、有没有逐字时间、有没有译文，都一样时 LRCLIB 排在最后。

有的歌词把几句写在一行。解析时按短句拆开：中文和日文在空格处断，每段不超过 16 个字，长短尽量均匀。逐字时间缺失或倒退时按字数估算。拆分后按时间排序，同一时刻保留原顺序。五分之一以上的行要拆时，这份歌词算分句不正常。以前自动选到的这种歌词仍先显示，再在后台换成更好的。英文、韩文、带译文的行和制作名单不拆。

逐字歌词的空格按演唱的停顿加，常把词拆开，有的还把几句并成一行。同时有逐行歌词时，分句、空格和标点都用逐行的，只取逐字的时间。两份按文字对应，忽略空格、标点和大小写，一句逐字可以对应连续几句逐行，每句首词与行首相差不超过 1.5 秒。词跨过句界或对不上时保留逐行时间。逐字稿只有开头时保留逐行全文。

自动匹配先核对歌名、歌手、版本和时长，打分只用于手选列表排序。有可靠时间轴且证据一致时直接选用。英文「姓, 名」倒序后须命中歌手词库，括号内外的署名须指向同一位歌手，才合并为同一个名字。裸曲名遇到不同歌手时，检查所有与视频相差不超过 3 秒的同版候选。只有两个来源能印证同一录音，并且 8 秒内没有其他歌手的同版候选，才自动采用。候选顺序不影响判断，同一批有匹配的演唱版时不因伴奏排在前面就跳过。

平台识别的曲名会多带视频没写的版本名（「Xmas Ver.」），这时去掉版本名的曲名也查，由时长决定是哪一个。分 P 名只写了画面或字幕的，按视频标题找，Rust 的 `generic_part` 和前端的 `isGenericPart` 用同一份词表，一起改。

时长缺失或不符（`untimed`）、有歧义或把握低（`candidates`）时，先显示视频字幕，再用已取的字幕核对最多三条候选，时间轴和内容都对得上才自动绑定。纯音乐和合集的 `skip` 只跳过正式歌词，不清除字幕。界面怎么选来源见[沉浸页](ui-spec.md#沉浸页)。

`mv` 标识视频形式。单曲 MV 超出常规时长容差时，只有视频比原曲长且延长不超过原曲时长的 50%、原始标题明示的完整歌名和歌手与候选一致、版本和语种相容，才允许复用原曲。翻唱、现场和 MV 的时长超出常规容差、又没有写明倍速时，返回 `untimed`。多分 P、合集、循环、串烧、片段、剪辑和加长版不适用。复用时 `recording=originalSong`、`timeScale=1`。显示曲名去除 MV 标签，匹配保留原始标题。

自动绑定把录音关系、依据、版本和倍率按 BV 与分 P 的 CID 保存在 `lyrics-bindings.json` 的 `automatic` 中。手动改绑或清除绑定会移除对应的自动信息。用户偏移与自动校准的存储规则见[存储层](storage.md)。

### 字幕和自动校准

`list_subtitles` 传 BV、CID、账号代际与登录状态，先以游客请求，明确要求登录后才带当前账号重试，只返回语言、名称、AI 标志和登录要求。`get_subtitle_lines` 按该列表查找地址，禁止重定向和 Cookie，只接受 HTTPS 字幕源，上限 4 MiB。

`resolve_lyrics` 仅在 `status=error` 且来源遇到网络故障、超时或 HTTP 5xx 时返回 `retryable: true`，字幕接口把这类错误写成「字幕网络请求失败」。前端只对当前歌曲的匹配、字幕列表和每个字幕文件各延时 3 秒重试一次；受限、验证码、需登录、空正文、格式错误，以及主动 AI 识别、强制重匹配和 `more` 补查都不自动重试。换歌、换号或手选来源取消待重试任务。

提前准备下一首时，先查分 P 缓存，未命中调用一次 `get_video_meta`，只为单 P 准备，按当前 BV、CID 和目标 BV 去重，`resolve_lyrics` 关闭 AI 识别和强制刷新。切歌时可接手在途请求，只复用成功结果，受限结论不随字幕缓存过期。切歌、换号或下一首变更后，旧结果不得覆盖新状态。

`align_lyrics` 没传字幕行时只查本地结果；传了就由 Rust 计算剩余倍率与毫秒偏移，`force` 绕过缓存。仅 `reason=null` 可采用，显示时间为 `原始秒数 × 版本倍率 × 剩余倍率 + biasMs / 1000`。`set_lyrics_offset` 始终代表手动选择。`restore_lyrics_timing` 用 `automatic=false` 锁定版本时间轴，`true` 解除锁定并遵循全局开关。

固定偏移移植自 BiliMusic-Desktop，见 [alignment.rs](../src-tauri/src/lyrics/alignment.rs) 和 [MIT 声明](../src-tauri/src/lyrics/BILIMUSIC-DESKTOP-LICENSE)，差分测试用上游的固定种子逐组核对。Rust 只有 OpenCC 单字表，没有词组转换，多义字的匹配可能和上游不同。

[漂移检测](../src-tauri/src/lyrics/alignment/drift.rs)需要至少 8 处证据，跨度至少 60 秒且达到歌词跨度的 70%，并且前中后三段都明显改善，才允许缩放。

只有 `timingConflict=true` 才自动改用字幕：至少 5 处匹配、覆盖歌词的 30% 且跨越 15 秒，并且段落偏移冲突（`inconsistent`）、倍率越界（`range`），或连续 3 处都偏 1.2 秒以上（`nonlinear`）。证据不足（`drift`、`insufficient`）或有多条可信时间轴（`ambiguous`）时保留原歌词。手选来源、手动绑定、手动校准和锁定时间轴都不会触发切换。

### 账号与高音质命令

账号状态、刷新和退出使用 `get_account_status`、`refresh_account_profile`、`account_logout`。桌面扫码使用 `account_qr_generate` 和 `account_qr_poll`，安卓通过 `account_web_login` 打开[独立登录页](backend-architecture.md#安卓登录)。`prepare_audio` 接受可选参数 `allowHires`（缺省为允许）和 `allowDolby`（缺省为不允许），`AudioQuality` 支持 `"hires"` 和 `"dolby"`，`AudioResponse` 包含 `availableAudioIds: number[]` 和可选的 `audioBitrates`（音轨 ID → kbps）。账号 DTO 金样位于 `tests/fixtures/contract/account-status-view-{some,none}.json`、`qr-login-session.json`、`qr-poll-result-{some,none}.json`，由真实 Rust DTO 序列化生成并经 `types/contract-fixtures.ts` 编译期核验。

系统未允许读取登录信息时，`AccountAuthStatus` 为 `locked`，播放和搜索继续使用游客身份。`refresh_account_profile` 可重试，成功读取账号后推进代际。仅用户确认替换后，`account_qr_poll` 或 `account_web_login` 才传可选的 `replaceLocked: true`，未确认不得写入，锁定期间不能退出并清除凭据。凭据格式损坏提示重新登录。

### 收藏夹、关联来源与关注新作命令

`Playlist` 的 `linkedSource` 为空时省略，兼容原 `playlists.json`。`open_bilibili_source_url` 只放行严格校验后的 B 站收藏夹、空间合集、系列和稍后再看的 HTTPS 链接。

### 视频互动与评论

`interaction_video` 按 BV 读取公开稿件信息和真实作者，并带回同一响应里的播放、点赞、投币、收藏、评论数和发布时间（秒）。缺失或异常的数值为 `null`，前端不显示。`interaction_status`、`interaction_balance`、`interaction_folders` 使用账号代际查询互动状态、余额和自建收藏夹中的选中位置。`interaction_comments` 按登录状态、视频、排序、页码与可选根评论读取。视频、作者、评论和收藏夹 ID 均为十进制字符串。回复的 `parent` 和 `dialog` 分别是父评论和对话 ID，没有时为 `null`。「查看对话」只筛选本楼已加载的回复，缺少对话 ID 时沿父评论查找，不自动补页。

首次打开表情面板时调用 `interaction_emotes`。游客读取官方默认包，登录后读取账号的评论表情面板。只显示可用的表情，图片沿用评论的 HTTPS 域名校验，没有图片时显示文字。成功结果只在当前账号代际内缓存，失败后可手动重试。

`interaction_write` 接收账号代际、BV、稿件 ID 和单一操作，Rust 复核目标后**只提交一次**。投币成功时返回附加点赞的结果，其余成功返回 null。

- 验证挑战立即停止。超时、取消或响应不完整时不重发，只回查。
- 结果不明时占住这笔额度。关系接口和稿件投币明细都确认当前枚数后才能再投，至少等 15 秒再核对；计时结束本身不解锁。连接未建立或明确拒绝时释放占位。
- 已确认的投币数按登录会话和稿件记在内存里，关系接口滞后时沿用，退出、过期或换号时清除。
- 评论文本不解析 HTML，`open_comment_link` 只允许不含凭据的 HTTP(S) 网页。

## fixture 生成与更新

普通 cargo test 只读 fixture。输出样例由真实 DTO 序列化成紧凑 JSON，无尾部换行，避免 CRLF 检出影响字节比较。只有显式设置 UPDATE_CONTRACT_FIXTURES=1 才写输出样例。

PowerShell：

```powershell
$env:UPDATE_CONTRACT_FIXTURES = '1'
try {
    cargo test --workspace _contract_fixture -- --skip command_input_contract_fixtures_deserialize --test-threads=1
} finally {
    Remove-Item Env:UPDATE_CONTRACT_FIXTURES
}
cargo test --workspace
npm run typecheck
```

更新后审阅 JSON 的变化，不要只改样例来迁就没授权的行为变化。

## 新增或修改命令

1. 核对 Rust 签名、注入参数、cfg、返回类型和 serde 属性。State 和 AppHandle 不进入前端参数。
2. 新增 DTO 要有输出样例或输入样例，双向类型两种都做，Option 覆盖有值和空值。
3. 更新 CommandMap、DTO 与 `types/contract-fixtures.ts`。每条命令占一行，守卫按行解析。
4. 前端调用的命令名必须是字符串字面量。只在调试版注册的命令要登记在守卫的 `DEBUG_ONLY_COMMANDS`。
5. 跑 `cargo test --workspace`、`node --test` 和 `npm run typecheck`。

## 时长输入与存储边界

TrackSnapshotInput.durationSeconds 接受非负 JSON 整数，直接保留 u64 精度；小数先检查有限性和原值非负，再四舍五入，结果必须小于 2^64。-0 接受为 0；负数和越界值拒绝。

这影响 record_play、toggle_favorite、add_to_playlist、create_imported_playlist 的外部曲目输入。TrackSnapshot、PlaybackState 的队列元素、数据文件读取和备份导入保持严格整数校验。前端 playbackTrackSnapshot 已取整；currentTrackSnapshot 的播放记录快照保留取流结果的小数。

## 事件

桌面端 Rust 通过主窗的 `window.desktopShell` 调用 `closeRequested()` 询问关闭方式、`prepareExit(id)` 请求保存队列、`openMini()` 打开小窗、`openSettings(category?)` 打开设置（macOS 应用菜单）。隐藏或唤回主窗后调用 `refreshHidden()`。这些都不新增 IPC 监听。

| 名称 | 载荷 | 来源 |
|---|---|---|
| playback-remote | `RemotePlaybackState` | [安卓播放服务](backend-architecture.md#安卓播放服务)，完整队列另取快照 |
| sync-status-changed | `SyncStatusEvent` | [云同步](design/sync.md#前端契约)状态变更 |
| sync-exit-notice | `SyncExitNotice` | 桌面退出前补同步 |
| taskbar-media-control | previous / play_pause / next | Windows 任务栏、托盘和 macOS 菜单栏共用 `taskbar::send_media_control` |
| global-shortcut | previous / play_pause / next / volume_up / volume_down | ShortcutBindings::entries，经 shortcuts.rs emit |
| mini-player-state | MiniPlayerStatePayload | `ui/mini/mini-player-host.ts` 经 emitTo 发给 mini |
| mini-player-command | `{ action: "previous" \| "toggle_play" \| "next" }`，或 `{ action: "toggle_favorite", bvid }` | `ui/mini/window-controller.ts` |
| mini-player-lyrics | `{ lines: { time, text }[], timeScale, offsetMs, ai }`，没有可用歌词时为 null | `ui/mini/mini-lyrics.ts` 经 mini-player-host 发给 mini |
| mini-player-lyrics-enabled | 布尔值，小窗歌词开关 | `ui/mini/window-controller.ts` |
| mini-player-hover | 布尔值，指针是否在小窗里 | `mini_hover.rs`，仅 macOS |
| mini-player-ready | 无载荷；Tauri event 插件把 None 序列化为 null | `ui/mini/window-controller.ts` |

状态快照仅在已有显示曲目时附 `favoriteBvid`，收藏状态也按该 BV 计算。迷你窗在点击时发送该 BV。主窗仅在它与当前已显示曲目一致时执行收藏，忽略缺失或过期的目标。

`progress` 为 `{ seq, positionSeconds, durationSeconds, advancing, playbackRate, sentAtMs }`，清除态为 `{ seq }`。`seq` 按主窗进度样本递增，主题等消息可重复携带同一锚点。位置、时长单位为秒，`sentAtMs` 来自 `Date.now()`。`advancing` 表示音频正在推进，按钮仍使用 `isPlaying`。观察在迷你窗就绪后开始，关闭时解除。媒体边界事件更新锚点，连续推进时最多每 10 秒校准一次。

`mini-player-lyrics` 一次送整首，`time` 单位为秒，换算方式与沉浸页一致；小窗用 `progress` 推算当前句，到下一句开始时才更新。主窗在迷你窗就绪后才开始匹配和监听开关，关闭迷你窗或关掉开关就停。切歌先发 null。

本项目事件的 listen/emit/emitTo 使用精确载荷。框架 `tauri://`、`plugin:` 名称有独立边界；其它第三方名称需在 TauriExternalEventMap 中显式登记，默认载荷为 unknown。不得用这些重载掩盖业务事件载荷错误。

DOM CustomEvent 的 detail 继续在 WindowEventMap/DocumentEventMap 中维护，不与 TauriEvent.payload 混用。

## 播放页视频

主窗调用 `prepare_video({ bvId, cid?, quality?, codecs, metered? })`。省略或传空的 `cid` 取默认分 P。`codecs` 列出设备支持的编码（`avc`、`hevc`、`av1`）。`quality` 省略、为空或为 0 时优先选不超过 1080P 的最高 H.264 档。手选档位不可用时向下取最近的可用档。安卓检测到计费网络时传入 `metered: true`，只对自动清晰度[降一档](design/video.md)。

`VideoResponse` 中的 `videoUrl` 是本机代理地址，`qualityId` 是实际档位。`qualities` 从高到低列出 `{ id, label, available, reason }`，仅不可用时给出原因。`muxed` 为真时只有当前混合流一档，画面仍须静音。新请求取代未完成的请求，`release_video()` 取消请求并撤销视频地址。两条命令都不改变音频播放。

`get_danmaku({ cid })` 用游客身份请求一次，返回整个分 P 按时间排好的 `Danmaku[]`：`{ time, mode, size, color, weight, text }`，`mode` 为 1（滚动）、4（底部）、5（顶部）、6（反向）。没有弹幕返回空数组；受限和失败返回错误，界面不提示。视频和弹幕结果分别用 `video-response.json` 和 `danmaku.json` 校验。

## 命令的结果覆盖

完整命令签名见 [`CommandMap`](../types/command-contract.d.ts)，覆盖检查见[编译期用例](../types/contract-fixtures.ts)。数组和 Record 使用元素 DTO 的 fixture，基本类型和 null 不另造 JSON。下表只列出需要额外说明的命令。

| 命令 | Result 成功类型 | 行为与限制 |
|---|---|---|
| `playback_remote`、`playback_watch` | `null` | 安卓播放指令和状态订阅。`retryQuality` 在用户再次选中当前音质时发送，刚才降级了就重新尝试。`configure.loudness` 是[响度平衡](design/audio-quality.md#响度平衡)的档位（`off`、`standard`、`light`），旧快照的 `normalization` 开关对应标准或关闭，缺省为标准 |
| `playback_snapshot` | `RemotePlaybackSnapshot` 或 `null` | 读取完整队列。[播放服务](backend-architecture.md#安卓播放服务)通过 `playback-remote` 推送轻量状态，含 `audioId`、`availableAudioIds`、`audioBitrates` 和缓存写入标记 `cacheUpdated` |
| `merge_playback_journal` | `{ merged: number }` | 归并安卓播放日志，返回归并数量 |
| `account_web_login` | `AccountStatusView 或 null` | 打开 B 站登录页并等它结束，中途关掉返回 null；只有安卓能用，电脑上返回错误 |
| `open_background_settings` | `null` | 打开系统的后台管理页，只有安卓会调用 |
| `video_network_metered` | `boolean` | 安卓查询当前网络是否按流量计费 |
| `set_stage_fullscreen` | `null` | 安卓手机按 `full: boolean` 放开或恢复竖屏限制 |
| `set_system_bars` | `null` | 状态栏和手势条图标的深浅，只有安卓会调用 |
| `close_request_seen` | `null` | 主窗确认已收到关闭请求。传 `ask: true` 时先恢复最小化或隐藏的主窗，以便显示选择框 |
| `hide_to_tray` | `null` | 隐藏主窗。Windows 托盘不可用时返回错误；macOS 不依赖菜单栏图标，全屏时先退出全屏再隐藏 |
| `request_exit` | `null` | 启动[桌面退出流程](backend-architecture.md#桌面托盘与退出)，再次请求跳过补同步 |
| `exit_ready` | `null` | 主窗回传 Rust 本轮生成的 `id` 和 `saved: boolean` 报告最终保存结果，忽略其他轮次的确认。普通退出不因失败中止。以上四个命令均不对小窗和手机开放 |
| `check_for_update` | `AvailableUpdate 或 null` | `available-update.json`，返回 `version`、`status`（ready / pending）、`size`（字节或 null）、`installable`、`downloaded`（安卓已验证可安装的缓存包，桌面固定 false）、`blocked`（中文原因或 null）。null 表示没有新版，见[更新条件](design/updates.md) |
| `open_update_download` | `null` | 打开固定的发布页，不接受地址 |
| `open_update_notes` | `null` | 仅传数字三段式 `version`，Rust 校验后打开对应版本的发布页 |
| `download_update` | `boolean` | 仅主窗传 `version` 和递增的正整数 `id`。下载并验签成功返回 true，取消或旧请求返回 false。进度由 Rust 调用桌面的 `window.desktopShell?.updateProgress(id, received, total)` 或安卓的 `window.updateProgress?.(id, received, total)`，单位为字节，未知总量为 null |
| `cancel_update_download` | `null` | 传同一 `id`，即使下载尚未开始也能取消。迟到的取消和进度不影响新下载。收起安装确认或取消未保存提示时不调用，已验签的包保留 |
| `install_update` | `"unsaved" 或 "restarting" 或 "system" 或 "permission"` | 传 `force: boolean`，仅「仍要安装」为 true。只接受已验签的包。桌面先补同步，最终保存失败或超时且未强制时返回 unsaved，安装成功退出或返回 restarting。未保存或安装失败都保留包。安卓每次验包，返回 system（已交给系统安装界面）或 permission（需要授权）。验包失败删除文件并以 `UPDATE_INVALID:` 加中文原因返回错误，重试从下载开始 |
| `open_update_permission` | `null` | 安卓打开本应用的安装权限设置，等返回后检查授权，拒绝时返回错误。小窗不能调用下载、取消、安装和授权命令 |
| `search_videos` | `SearchVideo[]` | 数组元素见 `search-video-none.json`、`search-video-some.json`。仅 `source=channel` 时，不适合推荐的结果带 `skipChannel: true`，仍计入补搜和分页判断，合并频道列表时跳过。仅「合集」模式下符合搜索意图且适合听歌的结果带 `collectionRank`，表示当页分组前的相关性名次，从 1 开始。该字段仅供输出，读取搜索快照时忽略。可选参数 `source`、`manual`、`account` 与错误串见[搜索状态](design/search-state.md) |
| `get_music_ranking` | 每来源缓存、获取时间、更新状态及去重后的新歌 | 曲目元素；`ranking-track-none.json`, `ranking-track-some.json` |
| `get_yt_dlp_availability` | `YtDlpAvailability` | `yt-dlp-availability.json`。返回实际查找的 `path` 和 `available`，缺失时按[资源路径规则](storage.md#windows-安装版与免安装版)提示 |
| `delete_ai_key` | `AiConfigView` | 仅清除已保存的 Key |
| `get_lyrics_by_id` | `Lyrics` | 纯文本以 plainText 返回，hasLyric 为 true 且 lines 为空。同步歌词保留 lrc、trans、hasLyric 和 lines（time 为秒，可含 translation、words）；`lyrics.json` |
| `resolve_lyrics` | `ResolveOutcome` | 与 search_lyrics_songs 共用 options。手动绑定和缓存的已确认身份优先，推荐与 AI 提取只用于检索，禁止用上传者补歌手。启用的来源同时查，先得到有把握的结果就返回；标题没有歌手时，一个来源里同名的至少两条而且都是同一位歌手才算有把握。每个来源可以连发 3 个请求，长期平均每 1.1 秒一个，遇到 412、429 立即停。`more` 为 true 表示没等完所有来源，前端可带 `options.more=true` 在后台再查一次：质量更高才更换自动绑定，发现无法排除的同名歧义就撤回。status：auto 自动绑定，bound 已有绑定，untimed 只差时长，candidates 待手选或核对，plain 无时间轴，none 无结果，skip 主动跳过，error 来源故障，blocked 风控停止。force 绕过候选否决和未命中缓存。matchInfo 见[歌词匹配结果](#歌词匹配结果) |
| `verify_lyrics_candidate` | `boolean` | 用已取的字幕核对一条候选。时间轴校准通过、至少 5 处匹配且歌词覆盖率达到 35% 才记成自动匹配（`source` 为 `subtitle`）。用户手选过、锁定或手动校准过、已排除的候选均不改。命令本身不联网，无需额外 fixture |
| `reject_lyrics_candidates` | `null` | 按 bvid、cid 记录本次展示的 songIds |
| `export_data` | `string 或 null` | 电脑返回备份路径，安卓返回所选文件的显示名，取消为 null |
| `export_diagnostics` | `string 或 null` | 电脑返回诊断文本的路径，安卓返回所选文件的显示名，取消为 null |
| `record_frontend_error` | `null` | 写入本地日志，不向前端报错 |
| `import_data` | `string 或 { message, backgroundPath } 或 null` | 电脑返回导入说明，安卓另带本机背景图路径（未导入背景时为 null），取消为 null |
