# 前后端命令与事件契约

## 文件与边界

- `types/command-contract.d.ts`：DTO、输入类型声明、命令的 Args/Result 映射及 invoke 签名。
- `types/event-contract.d.ts`：本项目 Tauri 事件及第三方/框架边界。
- `types/tauri.d.ts`：将上述声明接到现有 `window.__TAURI__`，主窗口、迷你窗共用。
- `tests/fixtures/contract/`：输出金样（含 Some/None、联合条目及嵌套可空样例）及仅输入样例。
- `src-tauri/src/contract_tests.rs` 与各 DTO 所属模块的测试区：Rust 序列化和输入反序列化检查。
- `types/contract-fixtures.ts`：编译期 JSON 样例赋值、全部命令结果覆盖、正确调用和 `@ts-expect-error` 反例。
- `tests/command-contract.test.ts`：注册/映射/前端调用集合，以及播放进度快照的取整特征。

生产 JS 仍使用现有 invoke，全局声明不增加运行时包装。`home.ts` 的 invokeWithTimeout 只转发命令并附加超时；invokeAppearance 是原 invoke 的别名，自动保留其泛型签名。

## JSON 类型规则

1. 命令顶层参数使用 Tauri 默认 camelCase。DTO 内部字段只遵循自身 serde，不自动递归改名。
2. 输出 Option 默认声明为 `字段: T | null`，显式跳过 None 的字段声明为 `字段?: T`。输入 Option 可以缺省，声明为 `字段?: T | null`。输入、输出方向不同的类型分别声明。
3. unit 输出为 null；Result 的成功类型是 T，不是 `{ Ok: T }`。Promise 的类型不描述 reject 载荷。
4. 整数的 JSON 表示是 number；Map 是 Record，BTreeSet 是数组。number 不保证整数性或 u64 精度范围，Rust 仍负责验证。
5. Rust String 保持 string，不把取流方式、歌词状态、AI 接口规范擅自收窄为业务联合类型。
6. invoke 只能使用 CommandMap 的键。无参数/只有可选参数的命令允许省略参数对象；必填参数有负向类型用例。
7. DTO 只声明真实字段。歌词兼容性探测的 camelCase 别名不是 Rust 输出字段，不能为消除诊断而补进 DTO。

### C1 资料库条目

`list_favorites`、`FavoriteToggleResult.items`、`reorder_favorite` 与 `Playlist.items` 改为 `LibraryEntry` 联合：`kind=video` 携带 entryId 与原 video 快照；`kind=collection` 携带 entryId、合集摘要、完整 snapshot 与 sourceStatus。kind/sourceStatus 的字面量来自真实 Rust enum，未收窄原 Rust String 字段。取流命令不变。

RankingTrack、TrackSnapshot、TrackSnapshotInput、PlayHistoryItem 和 LyricsOptions 可携带 `musicMetadata: { title: string, artist: string }`。缺省时省略该字段。仅平台音乐署名使用此字段，普通 UP 主和 AI 推荐不作为明确署名。自动匹配仍核对视频版本、器乐标记和时长，多分 P 不套用整条视频的署名。

已有视频详情和分 P 缓存（`VideoMeta`、`CachedVideoPages`）可携带单 P 唯一 BGM 的 `musicMetadata`，仅含曲名，`artist` 为空。命中相同 BV、CID 且有时长和标题佐证时，可作为 `platformMetadata` 补充曲名。它不覆盖已有署名或绑定，不用于翻唱、现场、片段等版本，不触发额外请求。

新增 `toggle_collection_favorite`、`add_collection_to_playlist`、`add_collection_videos_to_playlist`、`update_collection_entry`、`remove_collection_entry`。合集输入必须包含完整 LibraryCollection；更新/删除以 entryId 与可选 playlistId 定位，更新返回 false 表示引用已移除。批量拆分返回 playlists、added、duplicates，一次原子写入。`get_collection_page` 新增可选 refresh，首屏刷新可带完整 snapshot，分页/缓存返回中的 snapshot 可以为 null。

`library-entry-video`、`library-entry-collection`、`library-collection`、`collection-page` 由真实 DTO 生成；JSON 模块把枚举判别字段推宽为 string，因此类型样例用带运行时校验的字面量转换，另有 Node 回归检查真实 fixture 的判别值。资料库文件 v1/v2 与按需写出规则见 [存储](storage.md)。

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
| `source` | 歌词来源为开放字符串，支持 `vkeys`、`lrclib`、`import` 和后续新增来源。未知时为 null。备份恢复沿用原绑定来源。 |
| `evidence` | 依据数组可包含 `platformMetadata`、`title`、`lexicon`、`ai`、`manualBinding`，默认空数组。 |

自动匹配先核对歌名、歌手、版本和时长，打分只用于手选列表排序。有可靠时间轴且证据一致时直接选用。英文「姓, 名」倒序后须命中歌手词库，括号内外的署名须指向同一位歌手，才合并为同一个名字。裸曲名遇到不同歌手时，检查所有与视频相差不超过 3 秒的同版候选。只有两个来源能印证同一录音，并且 8 秒内没有其他歌手的同版候选，才自动采用。候选顺序不影响判断。

时长缺失或不符（`untimed`）、有歧义或把握低（`candidates`，身份为 `pending` 或 `unknown`）时先显示视频字幕，再用已取的字幕核对最多三条不同候选。时间轴和内容都对得上才自动绑定，核对失败继续用字幕。没有候选也可以用字幕。没有可用字幕时，`untimed` 只显示不跟随播放的歌词全文，`candidates` 保留封面与手选入口。纯音乐不自动用 AI 字幕。

`mv` 标识视频形式。单曲 MV 超出常规时长容差时，只有视频比原曲长且延长不超过原曲时长的 50%、原始标题明示的完整歌名和歌手与候选一致、版本和语种相容，才允许复用原曲。翻唱、现场和 MV 的时长超出常规容差、又没有写明倍速时，返回 `untimed`。多分 P、合集、循环、串烧、片段、剪辑和加长版不适用。复用时 `recording=originalSong`、`timeScale=1`。显示曲名去除 MV 标签，匹配保留原始标题。

自动绑定把录音关系、依据、版本和倍率按 BV 与分 P 的 CID 保存在 `lyrics-bindings.json` 的 `automatic` 中。手动改绑或清除绑定会移除对应的自动信息。用户偏移与自动校准的存储规则见[存储层](storage.md)。

### 字幕和自动校准

主窗按[播放页匹配时机](ui-spec.md#沉浸页)调用 `list_subtitles`，小窗歌词打开或提前准备下一首时也使用同一接口，传入 BV、CID、账号代际与登录状态。先以游客请求播放器字幕元数据，明确要求登录后才带当前账号重试。优先使用现有 WBI 密钥缓存，冷缓存沿用 yt-dlp 的 BV/CID 参数，不额外请求导航或身份接口。列表只返回语言、名称、AI 标志和登录要求。`get_subtitle_lines` 按该列表查找地址，禁止重定向和 Cookie，只接受 HTTPS 字幕源，下载上限 4 MiB。播放页自动选中的字幕加载失败后按优先级尝试下一条，手选失败只提示。风控立即停止。

`align_lyrics` 接收歌词比较副本、来源、绑定歌曲、版本倍率、时长及字幕标识。未传字幕行时只查本地结果。传入字幕后由 Rust 计算剩余倍率与毫秒偏移，`force` 绕过已缓存结果。原文证据不足时再尝试逐行翻译。仅 `reason=null` 可采用，显示时间为 `原始秒数 × 版本倍率 × 剩余倍率 + biasMs / 1000`。字幕自身按视频时间显示，切换显示来源不改变校准用的语言。`set_lyrics_offset` 始终代表手动选择。`restore_lyrics_timing` 用 `automatic=false` 锁定版本时间轴，`true` 解除锁定并遵循全局开关。

固定偏移实现及版权见 [alignment.rs](../src-tauri/src/lyrics/alignment.rs) 和 [MIT 声明](../src-tauri/src/lyrics/BILIMUSIC-DESKTOP-LICENSE)。差分测试复用上游三组固定种子，在同一批规范化输入上比较偏移、行数和最大误差（拒绝时比较原因），按原顺序用 SHA-256 校验各组完整输出。WebView 使用原生 NFKC，Rust 复用 OpenCC 单字表。上游 opencc-js 还有词组转换，多义字和少数 Unicode 字符类别可能产生不同匹配，差分基准不包含这类转换差异。

[漂移检测](../src-tauri/src/lyrics/alignment/drift.rs)先在未按固定偏移筛选的有序匹配链上估计远距离点对的斜率中位数，再剔除离群点并拟合。缩放需要至少 8 处证据，跨度至少 60 秒且达到歌词跨度的 70%，每个时间段至少两处有效匹配。三个时间段均须明显改善。倍率区间由 `SCALE_RANGE` 传入。

沉浸页和小窗只在 `align_lyrics` 返回 `timingConflict=true` 时自动改用字幕，正式歌词仍可手选。至少要有 5 处匹配，覆盖歌词的 30% 且跨越 15 秒。满足这些条件后，段落偏移冲突（`inconsistent`）和倍率越界（`range`）可以换源。非线性错位（`nonlinear`）还要求连续 3 处匹配都提前或都滞后超过 1.2 秒。漂移证据不足（`drift`）、匹配不足（`insufficient`）或存在多条可信时间轴（`ambiguous`）时保留原歌词。手选来源、手动绑定、手动校准和锁定原始时间轴都不会触发自动切换。

三个样例分别覆盖缺少 `matchInfo` 的旧响应（`resolve-outcome-none.json`）、已确认且同时缩放与校准的自动绑定（`resolve-outcome-some.json`）、待确认（`resolve-outcome-pending.json`）。

### DTO 方向（按命令传输用途分类）

| 方向 | DTO | 样例与验证 |
|---|---|---|
| 仅输入 | TrackSnapshotInput | input-track-snapshot.json；Rust Deserialize 与 TS 输入赋值，不新增 Serialize |
| 双向 | TrackSnapshot | 输出金样；同时是 PlaybackState.queue 的输入元素，Rust 单独及嵌套反序列化、TS 队列赋值 |
| 双向 | PlaybackState | some/none 输出金样复用为输入；输出 page/cid 必有字段，输入可以省略 |
| 双向 | ShortcutBindings | some/none 输出金样复用为输入；输入允许省略绑定字段 |
| 仅输出 | AudioResponse（含 availableAudioIds）、AccountProfile、AccountStatusView、QrLoginSession、QrPollResult、VideoPage、SearchVideo、RankingTrack、YtDlpAvailability、BackgroundImage、AudioCacheSettings、AudioCacheUsage、FavoriteToggleResult、Playlist、ImportPage、SearchHistoryItem、PlayHistoryItem、UnavailableTrack、PurgeResult、Shortcuts、AiConfigView、AiConnectionTestResult、Lyrics、PageMeta、CachedVideoPages、VideoMeta、LyricsBinding、ResolveOutcome、Candidate、ScoredCandidate | 各自序列化金样与 TS 输出赋值；有 Option 或嵌套 Option 的样例包括 Some/None |

部分“仅输出”类型也实现 Deserialize 以读取数据文件；这不意味着它是前端命令的输入类型。LyricsBinding 当前没有命令返回，金样只用于锁定存储序列化。AiConfig 含 key、AccountCredentials 含扫码 cookie 与 refresh_token，均是内部存储类型，不生成契约 fixture 也不进入前端。

### 账号与高音质命令（8a-1）

新增 5 个 release 命令：`get_account_status`、`refresh_account_profile`、`account_qr_generate`、`account_qr_poll`、`account_logout`。`prepare_audio` 新增可选 `allowHires?: boolean | null`，`AudioQuality` 扩展 `"hires"`，`AudioResponse` 新增 `availableAudioIds: number[]`。账号 DTO 金样位于 `tests/fixtures/contract/account-status-view-{some,none}.json`、`qr-login-session.json`、`qr-poll-result-{some,none}.json`，由真实 Rust DTO 序列化生成并经 `types/contract-fixtures.ts` 编译期核验。

### 收藏夹、关联来源与关注新作命令（8a-2）

新增 7 个 release 命令：`list_account_favorite_folders`、`read_account_favorite_page`、`create_linked_playlist`、`refresh_linked_playlist`、`unlink_playlist`、`open_bilibili_source_url`、`get_following_music_feed`。`Playlist` 新增可选 `linkedSource?: LinkedSource`（`None` 时省略序列化，原 `playlist.json` 保持不变）。新增 DTO 包括 `LinkedSource`、`AccountFavoriteFolder`、`AccountFavoriteFoldersResponse`、`LinkedPlaylistResult`、`LinkedPlaylistRefreshResult`、`FollowingMusicFeedResponse`，对应 8 份金样位于 `tests/fixtures/contract/playlist-linked.json`、`account-favorite-folders.json`、`linked-playlist-result-{some,none}.json`、`linked-playlist-refresh-result-{some,none}.json`、`following-music-feed-{some,none}.json`。`open_bilibili_source_url` 仅放行严格校验后的 B 站收藏夹、空间合集/系列与稍后再看 HTTPS 链接。

### 视频互动与评论（8b）

`interaction_video` 按 BV 读取公开稿件信息和真实作者，并带回同一响应里的播放、点赞、投币、收藏、评论数和发布时间（秒）。缺失或异常的数值为 `null`，前端不显示。`interaction_status`、`interaction_balance`、`interaction_folders` 使用账号代际查询互动状态、余额和自建收藏夹中的选中位置。`interaction_comments` 按登录状态、视频、排序、页码与可选根评论读取。视频、作者、评论和收藏夹 ID 均为十进制字符串。回复的 `parent` 和 `dialog` 分别是父评论和对话 ID，没有时为 `null`。「查看对话」只筛选本楼已加载的回复，缺少对话 ID 时沿父评论查找，不自动补页。

首次打开表情面板时调用 `interaction_emotes`。游客读取官方默认包，登录后读取账号的评论表情面板。只显示可用的表情，图片沿用评论的 HTTPS 域名校验，没有图片时显示文字。成功结果只在当前账号代际内缓存，失败后可手动重试。

`interaction_write` 接收账号代际、BV、稿件 ID 和单一操作。Rust 复核目标、使用当前凭据提交一次。投币成功时返回接口提供的附加点赞结果（布尔值），无此字段及其余操作成功时返回 null。验证挑战立即停止，结果不明时只回查。电脑和安卓都按当前登录会话、稿件记录已确认的投币数，关系接口滞后时沿用成功回执。连接未建立或明确拒绝时释放占位，其他接口刷新个人缓存不影响结算。超时、取消或响应不完整时不重发。关系接口确认已投后按新计数显示。尚未达到预期枚数时，至少等 15 秒再重新打开投币窗口或刷新互动状态。关系与稿件投币明细都确认当前枚数且不低于已确认值时，用户可以按剩余额度重新提交。迟到的明细可上调已确认枚数，不能解除新一笔提交的占位。计时结束本身不解锁，核实失败或受限仍拦截。退出、账号过期或换号时清除内存记录。评论文本不解析 HTML，`open_comment_link` 仅允许不含凭据的 HTTP(S) 网页。命令字段见 [CommandMap](../types/command-contract.d.ts)。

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

先更新输出测试再运行输入测试，避免首次生成时读取尚不存在的输出文件。`--test-threads=1` 避免更新期间同时读取正在写入的文件。仅输入 fixture 手工维护，必须同时通过 Rust Deserialize 和 TS 赋值；不要用伪造的 Serialize 实现替代验证。

更新后审阅 JSON 字节变化。不要只更新 fixture 来迁就未授权的行为变化。C1 的契约校验文件及声明文件若产生诊断，会直接失败，不能收入 UI 诊断清单。

## 新增或修改命令

1. 核对 Rust 签名、注入参数、cfg、返回类型和 serde 属性。State/AppHandle 不进入前端 Args。
2. 为新增 DTO 增加输出金样或输入 fixture；双向类型两种都做，Option 覆盖 Some/None。
3. 更新 CommandMap、DTO 与 `types/contract-fixtures.ts`；类型反例必须继续实际产生错误。
4. 注册守卫核对 debug = CommandMap；release = CommandMap − DEBUG_ONLY_COMMANDS。当前 debug-only 只有 debug_register_local_stream，新增成员必须显式修改守卫源码。
5. UI 调用必须属于 release 集合，实际命令名必须是字符串字面量。invokeWithTimeout 的内部转发单独检查，包装函数的调用点仍必须是字面量。
6. 执行 Rust debug/release、Node、npm typecheck 与 CRLF 克隆验证，审阅诊断变化；常规更新仅允许缩减清单。

现有命令映射守卫采用每行一条声明的格式棘轮；改格式时应明确调整扫描器，不能静默跳过解析不了的条目。

## 时长输入与存储边界

TrackSnapshotInput.durationSeconds 接受非负 JSON 整数，直接保留 u64 精度；小数先检查有限性和原值非负，再四舍五入，结果必须小于 2^64。-0 接受为 0；负数和越界值拒绝。

这影响 record_play、toggle_favorite、add_to_playlist、create_imported_playlist 的外部曲目输入。TrackSnapshot、PlaybackState 的队列元素、数据文件读取和备份导入保持严格整数校验。前端 playbackTrackSnapshot 已取整；currentTrackSnapshot 的播放记录快照保留取流结果的小数。

当前游客解析时长来源是 u64，yt-dlp 结果保留 f64，所以 CHANGELOG 描述已确认的 yt-dlp 播放记录问题。没有修改 prepare_audio、取消协调、代理、guest/WBI 或前端播放流程。

## 事件

桌面端 Rust 通过主窗的 `window.desktopShell` 调用 `closeRequested()` 询问关闭方式、`prepareExit()` 请求保存队列、`openMini()` 打开小窗。隐藏或唤回主窗后调用 `refreshHidden()`。这四项不新增 IPC 监听。

| 名称 | 载荷 | 来源 |
|---|---|---|
| taskbar-media-control | previous / play_pause / next | Windows 任务栏和托盘共用 `taskbar::send_media_control` |
| global-shortcut | previous / play_pause / next / volume_up / volume_down | ShortcutBindings::entries，经 shortcuts.rs emit |
| mini-player-state | MiniPlayerStatePayload | `ui/mini/mini-player-host.ts` 经 emitTo 发给 mini |
| mini-player-command | `{ action: "previous" \| "toggle_play" \| "next" }`，或 `{ action: "toggle_favorite", bvid }` | `ui/mini/window-controller.ts` |
| mini-player-lyrics | `{ lines: { time, text }[], timeScale, offsetMs, ai }`，没有可用歌词时为 null | `ui/mini/mini-lyrics.ts` 经 mini-player-host 发给 mini |
| mini-player-lyrics-enabled | 布尔值，小窗歌词开关 | `ui/mini/window-controller.ts` |
| mini-player-hover | 布尔值，指针是否在小窗里 | `mini_hover.rs`，仅 macOS |
| mini-player-ready | 无载荷；Tauri event 插件把 None 序列化为 null | mini.js；Tauri 2.11.3 event/plugin.rs 的 Option<JsonValue> |

状态快照仅在已有显示曲目时附 `favoriteBvid`，收藏状态也按该 BV 计算。迷你窗在点击时发送该 BV。主窗仅在它与当前已显示曲目一致时执行收藏，忽略缺失或过期的目标。

`progress` 为 `{ seq, positionSeconds, durationSeconds, advancing, playbackRate, sentAtMs }`，清除态为 `{ seq }`。`seq` 按主窗进度样本递增，主题等消息可重复携带同一锚点。位置、时长单位为秒，`sentAtMs` 来自 `Date.now()`。`advancing` 表示音频正在推进，按钮仍使用 `isPlaying`。观察在迷你窗就绪后开始，关闭时解除。媒体边界事件更新锚点，连续推进时最多每 10 秒校准一次。

`mini-player-lyrics` 一次送整首，`time` 单位为秒，换算方式与沉浸页一致；小窗用 `progress` 推算当前句，到下一句开始时才更新。主窗在迷你窗就绪后才开始匹配和监听开关，关闭迷你窗或关掉开关就停。切歌先发 null。

本项目事件的 listen/emit/emitTo 使用精确载荷。框架 `tauri://`、`plugin:` 名称有独立边界；其它第三方名称需在 TauriExternalEventMap 中显式登记，默认载荷为 unknown。不得用这些重载掩盖业务事件载荷错误。

DOM CustomEvent 的 detail 继续在 WindowEventMap/DocumentEventMap 中维护，不与 TauriEvent.payload 混用。

## 当前限制

- 不接入 ts-rs、specta、tauri-specta，不替换命令注册体系。
- strictNullChecks 尚未开启；类型中的 null 不等于现阶段能自动检测全部空值误用。
- 金样是代表性形状验证，不是对所有合法值、范围及版本的证明；业务校验与错误契约守卫继续保留。
- C1 一次性重建 UI 诊断清单。泛型条件元组转发及 Map 二元组推断各有一个诊断，仍在清单中，不用 any 或虚假 DTO 字段消除。
- Node 的契约守卫不依赖安装 TypeScript；编译期用例由 npm run typecheck 检查。
- 第三方事件及 Rust String 的业务枚举不在本批自动生成范围内。

## 播放页视频

主窗调用 `prepare_video({ bvId, cid?, quality?, codecs, metered? })`。省略或传空的 `cid` 取默认分 P。`codecs` 列出设备支持的编码（`avc`、`hevc`、`av1`）。`quality` 省略、为空或为 0 时优先选不超过 1080P 的最高 H.264 档。手选档位不可用时向下取最近的可用档。安卓检测到计费网络时传入 `metered: true`，只对自动清晰度[降一档](design/video.md)。

`VideoResponse` 中的 `videoUrl` 是本机代理地址，`qualityId` 是实际档位。`qualities` 从高到低列出 `{ id, label, available, reason }`，仅不可用时给出原因。`muxed` 为真时只有当前混合流一档，画面仍须静音。新请求取代未完成的请求，`release_video()` 取消请求并撤销视频地址。两条命令都不改变音频播放。

`get_danmaku({ cid })` 用游客身份请求一次，返回整个分 P 按时间排好的 `Danmaku[]`：`{ time, mode, size, color, weight, text }`，`mode` 为 1（滚动）、4（底部）、5（顶部）、6（反向）。没有弹幕返回空数组；受限和失败返回错误，界面不提示。

## 命令的结果覆盖

数组和 Record 使用元素 DTO 的 fixture；基本类型、null 不另造重复 JSON。下表与 CommandMap 一致。

| 命令 | Result 成功类型 | fixture 覆盖 |
|---|---|---|
| `read_public_favorite_page` | `ImportPage` | DTO；`import-page.json`；不需要额外 fixture |
| `create_imported_playlist` | `Playlist` | DTO；`playlist.json`；不需要额外 fixture |
| `set_taskbar_playback_state` | `null` | null；不需要额外 fixture |
| `playback_remote`、`playback_snapshot`、`playback_watch`、`merge_playback_journal` | 见 `RemotePlaybackSnapshot` | 只有安卓会调用，电脑上返回错误；状态由事件 `playback-remote` 推送，含实际音轨 audioId、可选音轨 availableAudioIds，缓存写入后附 cacheUpdated。`configure.normalization` 为响度均衡开关，旧快照缺省关闭 |
| `account_web_login` | `AccountStatusView 或 null` | 打开 B 站登录页并等它结束，中途关掉返回 null；只有安卓能用，电脑上返回错误 |
| `open_background_settings` | `null` | 打开系统的后台管理页，只有安卓会调用 |
| `video_network_metered` | `boolean` | 安卓查询当前网络是否按流量计费 |
| `set_stage_fullscreen` | `null` | 安卓手机按 `full: boolean` 放开或恢复竖屏限制 |
| `set_system_bars` | `null` | 状态栏和手势条图标的深浅，只有安卓会调用；不需要额外 fixture |
| `open_mini_player` | `null` | null；不需要额外 fixture |
| `mini_player_ready` | `null` | null；不需要额外 fixture |
| `exit_mini_player` | `null` | null；不需要额外 fixture |
| `close_request_seen` | `null` | 主窗确认已收到关闭请求。传 `ask: true` 时先恢复最小化或隐藏的主窗，以便显示选择框 |
| `hide_to_tray` | `null` | 隐藏主窗，托盘不可用时返回错误 |
| `request_exit` | `null` | 启动[桌面退出流程](backend-architecture.md#桌面托盘与退出)，再次请求跳过补同步 |
| `exit_ready` | `null` | 主窗确认队列已保存。以上四个命令均不对小窗和手机开放 |
| `check_for_update` | `AvailableUpdate 或 null` | `available-update.json`，按顺序返回 `version`、`installable`，见[更新条件](design/updates.md) |
| `open_update_download` | `null` | 打开固定的发布页，不接受地址 |
| `download_update` | `boolean` | 仅主窗传 `version`。下载并验签成功返回 true，取消返回 false。Rust 调用 `window.desktopShell?.updateProgress(received, total)`，单位为字节，未知总量为 null |
| `cancel_update_download` | `null` | 丢弃下载内容，包括已验签但尚未安装的内容 |
| `install_update` | `null` | 只接受已验签的安装包。启动安装器后退出，失败返回中文错误，可重新下载。小窗不能调用这三个更新命令 |
| `prepare_audio` | `AudioResponse` | DTO；`audio-response.json`；可选 `measuredLufs` 为 B 站提供的综合响度，缺失时按[音质设计](design/audio-quality.md)补测 |
| `prepare_video` | `VideoResponse` | `video-response.json` |
| `get_danmaku` | `Danmaku[]` | `danmaku.json` |
| `release_video` | `null` | 无需额外 fixture |
| `analyze_track_loudness` | `number 或 null` | 基本类型或 null；不需要额外 fixture |
| `cache_track_audio` | `string` | 基本类型；不需要额外 fixture |
| `get_audio_cache_settings` | `AudioCacheSettings` | DTO；`audio-cache-settings.json`；不需要额外 fixture |
| `set_audio_cache_settings` | `AudioCacheSettings` | DTO；`audio-cache-settings.json`；不需要额外 fixture |
| `get_audio_cache_usage` | `AudioCacheUsage` | DTO；`audio-cache-usage.json`；不需要额外 fixture |
| `clear_audio_cache` | `number` | 基本类型；不需要额外 fixture |
| `get_track_loudness` | `number 或 null` | 基本类型或 null；不需要额外 fixture |
| `get_video_pages` | `VideoPage[]` | 数组元素；`video-page.json`；不需要额外 fixture |
| `get_video_meta` | `VideoMeta` | DTO；`video-meta-none.json`, `video-meta-some.json`；不需要额外 fixture |
| `get_cached_video_pages` | `Record<string, CachedVideoPages>` | Record 值；`cached-video-pages.json`；不需要额外 fixture |
| `cancel_prepare_audio` | `null` | null；不需要额外 fixture |
| `debug_register_local_stream` | `string` | 基本类型；不需要额外 fixture |
| `search_videos` | `SearchVideo[]` | 数组元素见 `search-video-none.json`、`search-video-some.json`。仅 `source=channel` 时，不适合推荐的结果带 `skipChannel: true`，仍计入补搜和分页判断，合并频道列表时跳过。仅「合集」模式下符合搜索意图且适合听歌的结果带 `collectionRank`，表示当页分组前的相关性名次，从 1 开始。该字段仅供输出，读取搜索快照时忽略。可选参数 `source`、`manual`、`account` 与错误串见[搜索状态](design/search-state.md) |
| `get_music_ranking` | 每来源缓存、获取时间、更新状态及去重后的新歌 | 曲目元素；`ranking-track-none.json`, `ranking-track-some.json`；不需要额外 fixture |
| `get_stream_source` | `string` | 基本类型；不需要额外 fixture |
| `get_yt_dlp_availability` | `YtDlpAvailability` | `yt-dlp-availability.json`。返回实际查找的 `path` 和 `available`，缺失时按[资源路径规则](storage.md#windows-安装版与免安装版)提示 |
| `set_stream_source` | `string` | 基本类型；不需要额外 fixture |
| `open_bilibili_video` | `null` | null；不需要额外 fixture |
| `choose_background_image` | `BackgroundImage 或 null` | DTO；`background-image.json`；不需要额外 fixture |
| `load_background_image` | `BackgroundImage` | DTO；`background-image.json`；不需要额外 fixture |
| `list_favorites` | `TrackSnapshot[]` | 数组元素；`track-snapshot.json`；不需要额外 fixture |
| `restore_favorites` | `LibraryEntry[]` | 数组元素；`library-entry-video.json`；不需要额外 fixture |
| `toggle_favorite` | `FavoriteToggleResult` | DTO；`favorite-toggle-result.json`；不需要额外 fixture |
| `reorder_favorite` | `TrackSnapshot[]` | 数组元素；`track-snapshot.json`；不需要额外 fixture |
| `list_playlists` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `create_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `rename_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `delete_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `add_to_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `restore_playlist_items` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `remove_from_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `reorder_playlist_item` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `reorder_playlist` | `Playlist[]` | 数组元素；`playlist.json`；不需要额外 fixture |
| `record_search_history` | `null` | null；不需要额外 fixture |
| `clear_search_history` | `SearchHistoryItem[]` | 数组元素；`search-history-item.json`；不需要额外 fixture |
| `restore_search_history` | `null` | null；不需要额外 fixture |
| `restore_search_state_history` | `SearchStateHistoryItem[]` | 数组元素；不需要额外 fixture |
| `get_shortcuts` | `Shortcuts` | DTO；`shortcuts-none.json`, `shortcuts-some.json`；不需要额外 fixture |
| `set_shortcuts` | `null` | null；不需要额外 fixture |
| `record_play` | `null` | null；不需要额外 fixture |
| `get_play_history`、`delete_play_history`、`restore_play_history` | `PlayHistoryItem[]` | 数组元素；`play-history-item.json`；不需要额外 fixture |
| `list_cached_bvids` | `string[]` | 基本类型；不需要额外 fixture |
| `get_playback_state` | `PlaybackState 或 null` | DTO；`playback-state-none.json`, `playback-state-some.json`；不需要额外 fixture |
| `save_playback_state` | `null` | null；不需要额外 fixture |
| `clear_playback_state` | `null` | null；不需要额外 fixture |
| `mark_track_unavailable` | `null` | null；不需要额外 fixture |
| `clear_track_unavailable` | `null` | null；不需要额外 fixture |
| `list_unavailable_tracks` | `UnavailableTrack[]` | 数组元素；`unavailable-track.json`；不需要额外 fixture |
| `list_disabled_pages` | `Record<string, number[]>` | Record/数组；不需要额外 fixture |
| `set_page_disabled` | `null` | null；不需要额外 fixture |
| `clear_disabled_pages` | `null` | null；不需要额外 fixture |
| `purge_unavailable_tracks` | `PurgeResult` | DTO；`purge-result.json`；不需要额外 fixture |
| `get_ai_config` | `AiConfigView` | DTO；`ai-config-view-none.json`, `ai-config-view-some.json`；不需要额外 fixture |
| `set_ai_config` | `AiConfigView` | DTO；`ai-config-view-none.json`, `ai-config-view-some.json`；不需要额外 fixture |
| `test_ai_connection` | `AiConnectionTestResult` | DTO；`ai-connection-test-result.json`；不需要额外 fixture |
| `delete_ai_key` | `AiConfigView` | 仅清除已保存的 Key |
| `get_saved_recommendations` | `SavedRecommendations` | 数组元素；`search-video-none.json`, `search-video-some.json`；不需要额外 fixture |
| `get_lyrics_by_id` | `Lyrics` | 纯文本以 plainText 返回，hasLyric 为 true 且 lines 为空。同步歌词保留 lrc、trans、hasLyric 和 lines（time 为秒，可含 translation、words）；`lyrics.json`；不需要额外 fixture |
| `search_lyrics_songs` | `Candidate[]` | 数组元素；`candidate.json`；不需要额外 fixture |
| `get_lyrics_offset` | `number` | 基本类型；不需要额外 fixture |
| `set_lyrics_offset` | `null` | null；不需要额外 fixture |
| `resolve_lyrics` | `ResolveOutcome` | 与 search_lyrics_songs 共用 options，传本地曲名、分 P、秒数、来源和 AI 偏好。播放页未打开时静默匹配，`autoAi` 和 `useAi` 都关闭。展开时复用首轮结果，按设置决定是否补查。可选 recommendation 携带同 BV 推荐标题和已知歌手，禁止用上传者补歌手。手动绑定和缓存的已确认身份优先。推荐与 AI 提取仅用于检索。自动选择按歌名、歌手、版本、时长及实际时间轴筛选，在与最近有效时长差相距 3 秒内择优，优先逐字与翻译。score 仅用于手选列表排序。两个来源同时查，先得到有把握的结果就返回；标题没有歌手时，一个来源里同名的至少两条而且都是同一位歌手才算有把握，否则等另一个来源。每个来源可以连着发 3 个请求，长期平均仍是每 1.1 秒一个，遇到 412、429 立即停。没等完所有来源时 more 为 true（没有时省略），前端可带 `options.more=true` 在后台再查一次：等所有来源查完，质量更高才更换自动绑定，发现同名歧义无法排除时撤回刚才的自动绑定并返回 candidates，自动 AI 也只在这一次运行。none 无结果，plain 仅无时间轴，error 来源故障，blocked 风控停止，candidates 可手选或由字幕核对，skip 主动跳过，untimed 歌名、歌手和版本都对得上但时长缺失或差得多，带回歌词，不保存绑定，显示规则见[歌词匹配结果](#歌词匹配结果)，auto 自动绑定，bound 已有绑定。force 绕过候选否决和未命中缓存。matchInfo 与样例见[歌词匹配结果](#歌词匹配结果) |
| `verify_lyrics_candidate` | `boolean` | 用已取的字幕核对一条候选。时间轴校准通过、至少 5 处匹配且歌词覆盖率达到 35% 才记成自动匹配（`source` 为 `subtitle`）。用户手选过、锁定或手动校准过、已排除的候选均不改。命令本身不联网，无需额外 fixture |
| `set_lyrics_binding` | `null` | null；不需要额外 fixture |
| `reject_lyrics_candidates` | `null` | 按 bvid、cid 记录本次展示的 songIds；不需要额外 fixture |
| `get_recommendations` | `SavedRecommendations` | 数组元素；`search-video-none.json`, `search-video-some.json`；不需要额外 fixture |
| `export_data` | `string 或 null` | 电脑返回备份路径，安卓返回所选文件的显示名，取消为 null |
| `export_diagnostics` | `string 或 null` | 电脑返回诊断文本的路径，安卓返回所选文件的显示名，取消为 null |
| `record_frontend_error` | `null` | 写入本地日志，不向前端报错 |
| `import_data` | `string 或 { message, backgroundPath } 或 null` | 电脑返回导入说明，安卓另带本机背景图路径（未导入背景时为 null），取消为 null |
