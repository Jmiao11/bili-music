# 协作规则

前四节所有人都要遵守。最后一节「维护者流程」只适用于维护者和其 Agent；外部贡献者按[贡献指南](CONTRIBUTING.md)提交。

文中链接的文档都在本仓库内。

## 工作方式

- 从现有代码和真实需求出发，不凭空假设，也不武断限制技术路线。改动聚焦，不顺带重构无关部分，不覆盖他人的未提交改动。
- 先查[改功能指南](docs/where-to-change.md)，只读相关的代码和文档。
- 优先复用现有组件和代码。重大改造前，先看成熟开源项目的源码；许可兼容的可以复用，不兼容的只参考思路。
- 同一规则只写在一处，其他地方引用。先改现有文档，再考虑新增；过时内容直接删，历史看 Git。
- 界面改动先看[设计系统](docs/design/system/README.md)和[界面规则](docs/ui-spec.md)，设计数值以 `tokens.json` 为准，必须使用令牌和公共组件。

## 技术约束

**前端**（详见[前端架构](docs/frontend-architecture.md)）

- 单一 store，根组件同步渲染。主窗先挂载并安装根订阅，DOM、禁用和焦点状态在 action 返回前就要正确。未变化的投影按引用跳过。
- store 快照只读，Map 和 Set 写入新集合。`subscribe` 返回取消函数，不立即回调。同步操作提交一次；异步操作的开始、成功、失败分别提交。
- Vue 管理的节点只由组件写入，新增原生写入须登记并配反例。
- 恢复输入草稿时不触发 input、不提交、不记历史；切歌不改搜索草稿。
- 保持严格类型，不写显式 `any`，不用 Vue 私有调度 API，不引入第二套状态库或 Vitest。工具版本以 `package.json` 和锁文件为准。

**播放**

- 沿用现有的播放器、队列、随机、循环、取消、恢复和失败跳过，不另做一套。
- 只有 `ended` 触发自动前进；迟到的事件不影响新请求；取消不算失败；连续五首真实失败后停止；单曲循环遇到坏视频也跳过。
- 浏览搜索结果不影响播放队列，点击播放才建立队列。
- 播放页可以显示当前歌曲的原视频，只作静音画面：声音、队列和进度仍由播放器决定，画面只读声音的时间，出错不影响声音（详见[视频](docs/design/video.md)）。其他地方不在应用内播放视频，校验 BV 号后用系统浏览器打开。

**后端与身份**（详见[后端架构](docs/backend-architecture.md)、[搜索状态](docs/design/search-state.md)）

- 搜索和取流默认用游客身份。用户手动搜索没有结果时可以用账号补搜一次；受限时停下，由用户点击才用账号。后台请求始终用游客。
- 账号凭据存系统钥匙串，只在 Rust 内使用。账号与游客的缓存、受限状态相互隔离，退出或换号后丢弃迟到的结果。
- `cookies.txt` 只供 yt-dlp 兜底和补充游客标识，使用时过滤登录态，缺失或损坏不影响搜索。

**存储与接口**

- 坏文件或不支持的版本，不得用空数据覆盖。路径、兼容、备份和原子写入见[存储规则](docs/storage.md)。
- 改命令或事件看[契约](docs/contract.md)，改提示和确认看[操作反馈规范](docs/notification-guidelines.md)。

**窗口**

- 保留标题栏拖动和双击、八向缩放、最小尺寸、最大化圆角、迷你窗恢复。
- 主窗隐藏启动，同步初始化完成后只发一次 ready，不等待异步业务。

## 安全与依赖

- 不提交 cookie、API Key、运行时数据、下载的工具和 `.local-data`。
- 日志和报告不出现完整播放地址、cookie、设备标识或 Key。本地日志统一经 `diagnostics.rs` 脱敏，不上传。
- Key 只作为命令的临时参数，不进入 store、组件、跨窗消息和备份；界面只显示 Rust 返回的掩码和末四位。
- 背景图由 Rust 缩放后返回 data URL，不使用 `convertFileSrc`。
- 测试用合成数据、临时目录和本机回环服务，不读真实数据，不访问外网。
- 新依赖须说明用途和许可证。进入正式产物的、copyleft 的、许可证不明的，先征得维护者同意。只用于开发的传递依赖可用 MIT、Apache-2.0、ISC、BSD、0BSD、Python-2.0、CC0-1.0、Unlicense、BlueOak-1.0.0，数据包另可用 CC-BY-4.0。

## 验收与审批

- 开发中只跑受影响的测试，交付时跑一次全量，之后的修正只补跑相关测试。只有竞态、启动和安全边界才做变异测试。
- 前端全量：`node --test`、`npm run test:dom`、`npm run typecheck`、`npm run lint:css`、`npm run verify:dist`。
- Rust：`cargo fmt --all -- --check` 和受影响的测试；高风险改动再跑 `cargo build --workspace`、`cargo test --workspace`。
- 需求明确要改的行为，对应断言可以直接更新并说明；其他断言须先征得同意。保留的断言如果不再执行，停下检查。
- DOM 测试在挂载或重渲染后，用 `tests/dom/event-turn.ts` 等待再派发事件。
- 启动监听基线（G0）变化时，核对播放、请求、`trackchange`、媒体监听、跨窗同步，以及 `taskbar-media-control`、`global-shortcut`、`mini-player-ready`、`mini-player-command`。这些没变，更新基线并写明条数和首个 `trackchange` 的索引；有变化就停下请示。见[测试结构与守卫](docs/frontend-architecture.md#测试结构与守卫)。
- 说明里写清：改了什么、跑了哪些检查、哪些没测、需要手测什么。

## 维护者流程

### 授权

- 任务里写明的改动视为已授权，超出范围先确认。
- 取流、账号与凭据、存储格式、窗口配置和权限（capability），须在任务里单独写明。

### CI 分档

| 档位 | 范围 | 交付 |
| --- | --- | --- |
| 第一档 | 文档和协作规则 | 在本地 master 提交，信息末尾加 `[skip ci]`，由用户推送。`tokens.json` 和 `stylelint-baseline.json` 会影响检查，按第二档 |
| 第二档 | 普通前端、普通 Rust 及测试 | 功能分支上完成本地验收，用户手测后合并并推送，只看 master CI |
| 第三档 | 账号与凭据、播放核心与取流、存储格式与迁移、G0 受保护部分、依赖与锁文件、CI 与发版配置 | 本地全量验收并推送后直接汇报，用户手测通过即可合并；合并后看 master CI，真失败再补修，发布前必须全绿 |

升档先确认。同一任务的修正攒到一起，只推送一次。缺指定的 Node 版本时按第三档处理。

### Git

- 开工先核对分支、基线和工作区，不符就停。
- 分支用 `feat/`、`fix/`、`style/`、`refactor/`、`chore/`、`test/` 加英文短名。每批 1～3 个中文 Conventional Commits，只暂存本任务的文件。
- 不提交 `src-tauri/Cargo.toml` 的换行差异。
- 推送前先 fetch。出现分叉或意外改动就停，不用 rebase、`reset --hard`、强制推送绕过，也不改 remote、凭证和 Git 配置。
- 维护者自己的分支用 `git merge --ff-only` 合并，保留原提交。外部 PR 仍按[贡献指南](CONTRIBUTING.md)使用 squash。
- 合并、推送 master、删除分支、打 tag 和发布都由用户操作，Agent 不得代劳。GitHub 只读。

### 本地环境与临时文件

- 前端命令在安装 `node_modules` 的同一平台运行。Windows 上安装的依赖，在 WSL 里要通过 `pwsh.exe` 调用 Windows 的 Node。只有依赖缺失、损坏或与锁文件不一致时，才重新 `npm ci`。
- 仓库副本用 `git clone`、`git worktree` 或 `git archive`，只带跟踪文件。存在 `.local-data` 时可以继续，但不读取、不复制。
- 临时文件放在仓库外，用完清理，只清理本任务产生的。用户数据、未提交改动和依赖缓存不能动；删除被拒时列出路径。

### 发版

- 同步更新两个 `Cargo.toml`、`tauri.conf.json` 和 `Cargo.lock` 里的项目版本，不升级其他依赖。
- CHANGELOG 把「未发布」改成版本和日期，并补一个空节；存储有变化时，先写「升级前必读」。提交信息为 `chore: 版本号 X → Y`。
- 发布前完整回归：Node 最低版本与锁定版本、CRLF、全部守卫反例、双平台 CI、Windows 和 Mac 真机手测。
- 用户推送并确认 CI 后打 tag，Release 工作流统一打包并上传到草稿，流程见[发布与更新清单](docs/design/updates.md#发布与更新清单)。发布前核对八个附件：Windows x64 免安装 ZIP、安装版 EXE、两个 macOS DMG、两个 macOS 更新包、安卓 arm64 APK 和 `latest.json`。最后一步核对没通过就不发布。改动更新流程时，先用同一工作流的 `update-test` 打测试包，在真机上从旧版升级一次。
