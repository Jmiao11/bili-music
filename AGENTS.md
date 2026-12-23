# 协作规则

## 工作与文档

- 开工先运行 `git branch --show-current`，核对指定分支、基线和工作区。分支不符时停止；保留已有改动。按任务分步实现和验证，避免无关重构。
- 从[改功能指南](docs/where-to-change.md)定位实现、测试和专门文档，只读任务涉及的部分，复用已取得的上下文。保留少量核心规范，同一规则、参数或决策只在一处维护，其他位置引用。修改时清除已替代内容，历史优先通过 Git 追溯。避免重复盘点、全量日志和冗长报告。
- UI 先查[设计系统](docs/design/system/README.md)与[现行界面规则](docs/ui-spec.md)。`tokens.json` 管设计参数，正式组件、现有样式及测试管实现。新增或调整的样式优先使用 `var(--ds-*)`、`.ds-*` 和令牌，按需在既有作用域内渐进优化。

## 技术契约

- [前端架构](docs/frontend-architecture.md)维护同步启动、单一 store、Vue 写权、原生端口、焦点与两个窗口的构建边界。主窗先挂载并安装根订阅，DOM、禁用与焦点契约在 action 返回前成立。用 Vue 公开 `render()`，保留按引用跳过未变投影的行为。新增原生写入例外须按文件与完整表达式登记并配反例。
- Store 的 `subscribe` 返回取消函数且不立即回调。快照只读、结构共享，Map/Set 写入新集合，深冻结只在测试开启。订阅者异常报告并隔离。同步阶段提交一次，异步开始、成功、失败分别提交。非受控草稿保留各调用方读取、trim、恢复和分页时机；恢复不发 input、不提交、不记历史，切歌不写搜索草稿。
- 保持 Tauri v2、Cargo workspace、Vue 及 TypeScript 的现有栈。工具链精确版本以 `package.json` 和锁文件为准，TS 升级须等 Vue 工具链支持。保持严格类型、类型擦除与隔离模块、Vue 构建特性开关及产物 AST 守卫。不引入平行状态库或 Vitest，不写显式 any 或宽泛 Vue 模块声明，不使用 Vue 私有调度 API。
- [后端架构](docs/backend-architecture.md)维护取流、代理、身份核验和启动契约。改取流、Rust、窗口配置或 capability 须单项授权。搜索与取流默认使用游客身份，共用游客客户端、WBI 和身份缓存。扫码登录的账号凭据存系统钥匙串，只在 Rust 内使用，用于取流、字幕、互动、收藏夹、关注与推荐；搜索须用户主动切换才用账号身份，规则见[搜索状态](docs/design/search-state.md)。账号与游客的缓存、受限状态按账号代际隔离，退出或换号后丢弃迟到结果。沿用不依赖 cwd 的 cookies.txt 与 yt-dlp 资源路径。cookies.txt 仅供既有 yt-dlp 兜底和游客领取失败时补充 buvid3/buvid4/b_nut，过滤登录态，缺失或损坏不阻断搜索，缺任一 buvid 按既有 SPI 补齐。不在应用内播放视频，校验 BV 后用现有命令打开系统浏览器。
- 沿用现有播放器、队列、随机/循环、请求版本、取消、恢复与失败跳过。自动前进只由 ended 触发，迟到事件不影响新请求，取消不计失败，连续真实失败五首停止，坏视频在单曲循环下也跳过。搜索展示与播放队列隔离，点击才建立队列，仅同次搜索可分页扩展其队列与随机候选。首页榜单沿用游客 ranking/v2，失败只显示重试，显式刷新才强制拉取。
- [存储层规则](docs/storage.md)维护资料库路径、去重、v1/v2 兼容、备份和原子写入。坏文件或不支持的版本不得被空数据覆盖。搜索历史沿用 trim、大小写不敏感去重、累计次数、最新置前与上限 100，后台记录，清空无需确认。变更 IPC 查[命令与事件契约](docs/contract.md)，变更用户反馈查[操作反馈规范](docs/notification-guidelines.md)，保留 aria-live、项目自定义确认及设置导入的既有例外。
- 保留页面作用域、选择器和窗口交互契约，包括标题栏拖动/双击、八向缩放、最小尺寸、最大化圆角和迷你窗恢复。主窗完成同步初始化及平台、窗口和侧栏接线后只发一次 ready，不等异步业务。保持隐藏启动、一次性 watchdog 与现有窗口权限。

## 安全、依赖与临时资料

- cookie、API Key、运行时资料、工具和 `.local-data` 不提交。测试用合成数据、临时目录和回环服务，不读真实数据目录或访问外网业务服务。日志和报告不记录完整播放 URL、cookie、buvid3/buvid4/b_nut 或 Key。前端错误只记录脱敏的类型、消息、文件名和行列，不序列化事件或错误对象；本地运行日志统一经 `diagnostics.rs` 脱敏、限量和轮转，不上传，写入失败不阻断启动或业务。
- Key 仅作临时 action/command 参数，包括测试未保存的 Key，不能进快照、组件 props、投影、跨窗消息或导出备份。显示只用 Rust 返回的掩码与末四字符。背景图由 Rust 缩放并返回 data URL，localStorage 只存路径，不使用 convertFileSrc 或把路径放进 CSS。
- 仅开发使用且不进入 dist 的传递依赖可用 MIT、Apache-2.0、ISC、BSD-2-Clause、BSD-3-Clause、0BSD、Python-2.0、CC0-1.0、Unlicense、BlueOak-1.0.0，数据包另可用 CC-BY-4.0。报告列明新依赖；copyleft、许可证缺失或无法识别、进入 dist 的新依赖须单独授权。
- 临时任务书、交接、截图、脚本、日志和测试产物集中存放，结束即清理并简报路径。只清理本任务产物或已授权的历史资料；前置核对引用、运行依赖和可恢复性，保护有效资料、用户数据、测试基线、已有改动及依赖缓存。删除被拒时列出路径。
- 仓库外副本仅用本地 clone/worktree 或复制 Git 跟踪文件。先查敏感文件是否存在及跟踪状态，发现非跟踪运行时文件即停止。项目工具不按 `tools` 名称批量删除。仅对干净的临时 worktree 执行 `git worktree remove`，不用强制删除。

## 验收与审批

- 开发过程中只跑受影响的测试。纯文档检查链接和差异，等价生成调整检查产物及相关用例。针对竞态、启动可靠性及安全边界才做定向变异，每处 1–2 个，使用合规副本并恢复。守卫仅跑对应反例；同一任务只在交付时按[CI 分档](#ci-分档)跑一次全量验收，之后的修正只补跑受影响的测试，不必每次重跑全量。报告简列改动、检查、未测项和必要的手测或 CI 链接。
- 测试结构及类型/产物守卫见[前端架构](docs/frontend-architecture.md#测试结构与守卫)。测试真实入口，公共 helper 的新增能力显式选择。DOM 挂载或重渲染后用 `tests/dom/event-turn.ts` 等待下一个真实毫秒再派发事件，保留 Vue 的时间戳保护。
- 任务书明确要求改变的行为，对应的业务断言可直接更新并在报告中逐条列明；其他业务断言或预期的改动须先批准。保留断言执行次数变 0 立即停止。真实 App 挂载、SFC 扫描与冻结 helper 的纯环境接线可调整，保持原断言、预期及执行次数并简报。用 diff 核对冻结文件，只对改动的冻结文件报告 SHA。
- G0 变更逐条核对受保护部分：播放、请求、trackchange、媒体监听、跨窗同步与四项 IPC listen（taskbar-media-control、global-shortcut、mini-player-ready、mini-player-command）。受保护部分没有变化时，直接更新基线，并在报告中列出条数与首个 trackchange 索引，不需要事先批准；受保护部分有变化时，保留原 fixture 并立即停下请示。基线见[前端架构](docs/frontend-architecture.md#测试结构与守卫)。

## CI 分档

功能交付按任务明确档位。范围升档先确认。同一任务的修正累积后只推送一次；所需本地验收通过后才推送。

| 档位 | 范围与交付 |
| --- | --- |
| 第一档 | 纯文档和协作规则（`docs/**`、`*.md`）。在本地 master 提交，信息末尾加 `[skip ci]`，由用户检查并推送。 |
| 第二档 | 普通前端、普通 Rust 功能及对应测试。按 `.nvmrc` 在功能分支交付时完成一次本地验收（前端全量；普通 Rust 功能跑受影响的测试与格式检查）并报告可合并，之后的修正只补跑受影响的测试。用户手测后本地 squash 合并并推送 master，以 master CI 为唯一远程验证。缺指定 Node 版本按第三档执行并说明。 |
| 第三档 | 仅限高风险改动：账号与凭据、播放核心与取流状态机、存储格式与迁移、G0 受保护部分、依赖与锁文件、CI 和发版配置。功能分支交付时完成一次本地全量验收后推送，只读核查双平台 CI，之后的修正只补跑受影响的本地测试。双平台 CI 通过且用户确认手测通过、允许合并后，报告可合并，由用户合并。 |

交付全量验收包含：`node --test`、`npm ci`、`npm run test:dom`、`npm run typecheck`、`npm run lint:css`、`npm run verify:dist`（零类型诊断、G0 匹配、Windows/Darwin 产物字节一致、直接 eval/new Function AST 为零）。涉及 Rust 时，第二档普通 Rust 功能本地跑 `cargo fmt --all -- --check` 与受影响的测试，合并后以 master CI 为准；第三档高风险改动交付前再跑 `cargo fmt --all -- --check`、`cargo build --workspace`、`cargo test --workspace`。发布前完整回归含 Node 支持下限与锁定版本、CRLF、全部保留守卫反例、双平台 CI 和 Windows/Mac 真机手测。其他批次仅在平台界面行为变化时补对应手测。

## Git 与发版

- 功能分支用 `feat/`、`fix/`、`style/`、`refactor/`、`chore/` 或 `test/` 加英文短名。按档位操作。每批 1–3 个中文 Conventional Commits，仅暂存授权文件，不加 AI 署名、Co-Authored-By 或生成标记。排除 `src-tauri/Cargo.toml` 的本地换行差异与 `src-tauri/gen/schemas/` 的本地生成差异。
- 推送前 fetch 并确认远程分支是本地祖先；首次推送确认同名远程分支不存在。发现分叉、基线不符或非预期改动即停，禁止用 rebase、reset --hard 或修改 remote、凭证及 Git 配置来绕过。未推送历史只可在最终树相同时整理，已推送历史只追加，禁止 force push。
- 用户负责合并、推送 master、删除分支、创建及合并 PR。协作分支和外部 PR 均用 squash 合并。GitHub CLI/API 只读查看 CI，外部 PR 仅在用户要求时 fetch 对应 head 并只读审查。
- 发版同步更新根和 Tauri 的 Cargo.toml、tauri.conf.json 及 Cargo.lock 两个项目版本，不升级其他依赖。CHANGELOG 将「未发布」改为版本及日期并补空节，存储变化先写「升级前必读」。本地 master 版本提交为 `chore: 版本号 X → Y`。用户推送、确认最新 master CI 和完整回归后打 tag，核对 Windows x64 ZIP 与两个 macOS DMG 再发布。Codex 不推送 master、不打 tag、不发布。
