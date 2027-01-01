# 改功能指南

先在表里找到入口，再按需看右边的规则。状态和流程改在所属功能的 `*-state.ts` 和控制器，组件只接收 props，不直接调用 IPC。分层和例外见[前端架构](frontend-architecture.md)。

- 路径以 `ui/` 为准，组件在对应功能的 `components/`，外壳在 `app/components/`。Rust 在 `src-tauri/src/`，Kotlin 在 `src-tauri/gen/android/app/src/main/java/com/bili/music/`。
- 测试按功能名找：纯逻辑在 `tests/<名字>.test.ts`，真实界面在 `tests/dom/<名字>.dom.ts`，Rust 测试在模块内。下表只列名字对不上的。
- 界面任务先看[设计系统](design/system/README.md)和[界面规则](ui-spec.md)；动到命令、存储或提示时，再看[契约](contract.md)、[存储规则](storage.md)、[操作反馈规范](notification-guidelines.md)。

## 界面与外壳

| 功能 | 入口 | 规则和测试 |
| --- | --- | --- |
| 外壳、侧栏、标题栏、页面切换 | AppShell、Sidebar、WindowTitlebar；`app/shell-projection.ts`（文案和导航）、`shell-stages.ts`（动画阶段）、`sidebar.ts`、`window-controls.ts` | [外壳与四页](ui-spec.md#外壳与四页)；root-shell.dom |
| 样式 | `styles/`：`shell`（侧栏、播放栏）、`tracks`（列表、页头）、`home`、`search`、`library`、`dialogs`、`settings`、`queue`、`cover-strip`、`immersive`、`video`、`danmaku`、`mobile`、`tablet`、`touch`；其余在 `styles.css` | tracks-baseline.dom、ui6-layout |
| 曲目列和列宽 | TrackColumns、TrackRow；`app/track-columns.ts`、`features/tracks/track-column-state.ts` | [曲目列](design/track-columns.md) |
| 主题、强调色、背景图 | `features/settings/appearance.ts`、`settings-adapter.ts`、`settings-view.ts` | [背景图方案](ui-spec.md#背景图整窗方案与低档适配)；accent-color.dom、image-scheme |
| 动态背景 | DynamicBackground；`features/settings/dynamic-background.ts`、`features/playback/cover-colors.ts` | [动态背景](ui-spec.md#动态背景)；cover-colors |
| 启动和窗口就绪 | `app.ts` → `app/root-mount.ts` → `startup-before-main.ts` → `main.ts`；`main-window-ready.ts`；Rust `main_window.rs` | real-module-startup.dom、playback-startup-installation.dom |
| 欢迎页和升级亮点 | IntroDialog、ReleaseRecord；`features/home/intro-startup.ts`、`highlights.ts` | intro-startup、mobile.dom |
| 更新检查与安装 | HomeUpdateNotice、UpdateDialog；`features/home/update-install.ts`；Rust `commands/updates.rs`、`commands/updates/` | [更新规则](design/updates.md)；update-install.dom |

## 找歌与资料库

| 功能 | 入口 | 规则和测试 |
| --- | --- | --- |
| 首页、频道、推荐 | HomeDiscovery 及同目录组件；`features/home/home.ts`、`home-view.ts`、`discover-content.ts`；请求和频道缓存在 `store/app-state.ts`；Rust `home_feed/`、`ranking.rs`、`ai/recommendation.rs` | [发现音乐](design/discover-dashboard.md)；home-characterization.dom |
| 顶栏即时搜索 | HeaderSearchPopover；`app/header-discovery.ts`、`features/search/header-search-state.ts` | root-shell.dom |
| 搜索 | SearchForm、SearchIdle、SearchTabs；`features/search/search.ts`、`search-state.ts`；Rust `search.rs`、`account/search.rs` | [搜索状态](design/search-state.md)；search-characterization.dom |
| 合集页 | `features/collections/`；Rust `lyrics.rs`、`commands/media.rs` | [多 BV 合集](design/collections.md)；collections-library.dom |
| 收藏、歌单、弹窗、拖拽、库内搜索 | `features/library/`（`library-ui.ts`、`library-state.ts`、`library-entry.ts`）、`app/root-modals.ts`；Rust `library/` | [资料库内搜索](ui-spec.md#资料库内搜索)；library-lists-vue.dom、library-modal-*.dom |
| 收藏夹浏览、关联歌单、关注新作 | BiliFavoritesPage、PlaylistSource；Rust `library/linked.rs`、`library/linked/fetch.rs`、`home_feed/personal.rs` | account.dom；Rust linked、personal |
| 最近播放、缓存标记 | `features/recent/`；Rust `library/history.rs`、`audio_cache.rs` | [最近播放](design/recent-plays.md)；recent-plays.dom |
| 分 P 选择和禁用 | PagesList；`features/pages/video-pages.ts`、`pages-view.ts`、`page-selection.ts` | pages-*.dom、disabled-page-navigation |

## 播放

| 功能 | 入口 | 规则和测试 |
| --- | --- | --- |
| 播放栏、进度、切歌 | PlaybackBar；`features/playback/playback-core.ts`、`playback-commands.ts`、`platform/media-adapter.ts` | playback-ui-characterization.dom、playback-retry.dom |
| 队列规则（合集、分 P、随机） | `features/playback/playback-queue-state.ts`，安卓同一套规则在 `playback/src/queue.rs`，两边一起改 | playback-queue-cases、collection-playback-queue |
| 队列抽屉 | QueueDrawer、QueueDrawerRow；`features/playback/queue-drawer.ts`、`queue-drawer-view.ts` | [队列抽屉](design/queue-drawer.md)；queue-drawer.dom、queue-edit.dom |
| 取流 | Rust `resolve.rs`、`guest_playurl.rs`、`proxy.rs`、`ytdlp_adapter.rs`；安卓 `playback/src/source.rs` | [后端架构](backend-architecture.md#桌面取流) |
| 音质 | AudioQualityMenu、SettingsPanel；`features/playback/playback-core.ts`；Rust `guest_playurl.rs`、`audio_cache.rs` | [音质](design/audio-quality.md)；audio-quality、account.dom |
| 音量、响度 | `features/playback/playback-settings-state.ts`；Rust `loudness.rs`、`loudness_store.rs` | [响度平衡](design/audio-quality.md#响度平衡)；loudness-normalization |
| 提示 | PlaybackNotice；`features/playback/playback-notice.ts` | [操作反馈规范](notification-guidelines.md)；playback-notice |
| 播放页、画面三档 | ImmersivePlayer、StageOverlay；`features/immersive/picture.ts`、`stage-controller.ts` | [画面的三档](ui-spec.md#画面的三档)；picture-stage、video.dom |
| 歌词、字幕、校准 | LyricsDisplay、LyricsMatchPanel；`features/immersive/lyrics.ts`（匹配、滚动）、`subtitles.ts`（来源、校准）；Rust `lyrics/`、`account/subtitles.rs` | [沉浸页](ui-spec.md#沉浸页)、[匹配结果](contract.md#歌词匹配结果)；lyrics-sources.dom |
| 视频 | VideoStage、VideoLayer；`features/video/`；Rust `video.rs` | [视频](design/video.md) |
| 弹幕 | `features/danmaku/`；Rust `danmaku.rs` | [弹幕](design/danmaku.md) |
| 迷你窗 | MiniApp；`mini/window-controller.ts`；主窗侧 `mini/mini-player-host.ts`、`mini-player-projection.ts`、`mini-lyrics.ts`；Rust `mini_player.rs`、`mini_hover.rs` | [设置与浮层](ui-spec.md#设置与浮层)；mini-player-window.dom、mini-snapshot.dom |

## 账号、设置与平台

| 功能 | 入口 | 规则和测试 |
| --- | --- | --- |
| B 站登录 | AccountDialog、MobileMe；`features/account/`；Rust `account/` | [安卓登录](backend-architecture.md#安卓登录)；account.dom |
| 点赞、投币、评论 | `features/interactions/`；Rust `account/interactions.rs` | [视频互动与评论](contract.md#视频互动与评论) |
| 设置（主题、AI、快捷键、缓存、备份） | SettingsPanel 及各 Section；`features/settings/appearance.ts`、`settings-state.ts`；Rust `ai.rs`、`shortcuts.rs`、`library/backup.rs` | settings-privacy.dom、controls-settings-characterization.dom |
| WebDAV 同步 | SettingsSyncSection；Rust `library/sync/` | [云同步](design/sync.md)；sync-settings.dom |
| 托盘、关闭、退出、单实例 | CloseDialog；`app/desktop-shell.ts`；Rust `desktop_shell.rs`、`single_instance.rs` | [桌面托盘与退出](backend-architecture.md#桌面托盘与退出)；desktop-shell.dom |
| 手机和平板：导航、返回、抽屉、手势 | `app/mobile-nav.ts`（页面栈、转场）、`mobile-routes.ts`（打开页面、返回键）、`shared/{drag,sheet,row-gestures}.ts`、`features/immersive/player-sheet.ts`、`platform/viewport.ts` | [手机端规则](ui-spec.md#手机端)、[实现](frontend-architecture.md#手机端)；mobile.dom、mobile-gestures |
| 安卓播放 | `features/playback/remote-playback.ts`、`platform/remote-audio.ts`；Rust `playback/`、`playback_android.rs`；PlaybackService、PlaybackPlugin | [安卓播放服务](backend-architecture.md#安卓播放服务) |
| 安卓系统能力、开屏、打包 | `app/android.ts`；Rust `mobile.rs`；MainActivity、SystemPlugin、Splash*；`scripts/android/` | [安卓](backend-architecture.md#安卓) |
