# 前端架构

两个窗口的界面全部由 Vue 渲染。主窗口为单一 Vue 组件树，Rust 保持取流、代理、持久化与系统窗口职责。迷你窗由独立的 `ui/mini.ts` 模块入口与 `ui/mini/components/MiniApp.vue` 根组件同步渲染，主窗侧宿主发布契约保持。长期约束见 [AGENTS](../AGENTS.md)，功能定位见 [改功能指南](where-to-change.md)，过程记录见 [迁移历史](frontend-migration-history.md)。

## 目录约定

HTML直接引用的 `index.html`、`mini.html`、`app.ts`、`mini.ts`、`styles.css`、`mini.css` 留在 `ui/` 根目录，不改变HTML及构建产物路径。启动/外壳与跨页接线在 `ui/app/`，组合store在 `ui/store/`，平台和DOM/草稿端口在 `ui/platform/`，迷你窗宿主在 `ui/mini/`。新功能放 `ui/features/<功能>/`，同域state、控制器、投影与组件相邻；跨功能共用放 `ui/shared/` 或独立功能目录（曲目行在 `ui/features/tracks/`）。功能内部默认平铺，文件较多再设 `components/`；不引入路径别名。`store/app-state.ts`仍是原有组合工厂，`app/root-controls.ts`与`app/root-modals.ts`因跨功能接线留在app，不为目录拆实现。

## 启动与同步边界

`index.html` 中的 audio 在 `#app` 外。`app.ts` 第一个静态导入是 `app/root-mount.ts`：启动适配先应用平台与侧栏宽度，组合模块创建唯一 store、立即安装根订阅、读取快照，用公开 `render(h(App, props), host)` 完成首屏；之后其他控制器才求值；原 main-window-dom.ts 已删除，读取/事件节点由组件类型化ref回传到 platform/main-window-refs.ts。业务订阅不能抢在根订阅之前，尤其不能在嵌套提交后让外层旧快照成为最后一帧。

每次提交都同步走根投影，组件收到完整只读快照中的切片、稳定显示模型与稳定转交回调。业务回调在原控制器阶段安装，提前存在的组件事件不会提前开展业务。主入口直接调用首页的 `getApplicationStore()`，保持首次订阅与首投影时机。首页根据 Key 状态投影推荐或发现音乐的两个数据源。主路径无 nextTick/watch/RAF 合批；RAF 只用于原有动画、焦点阶段、主题同步及音量过渡等平台行为。

根渲染按引用缓存列表、播放控件、页面/设置及浮层模型。TrackRow 复用行模型和回调；纯进度不触及列表/行，高亮只改旧、新行，收藏只改对应行。数据/来源替换允许全量更新。root-shell、application-store 与真实 DOM 测试保护同步性、最先订阅、节点身份和未绑定草稿。

## 各层职责

| 层 | 所有权 |
|---|---|
| application-store / app-state / 各领域 state | 一个应用store、不可变提交、只读快照与领域actions；无DOM/IPC/平台时钟 |
| root-mount、root-controls/settings/playback/lists/modals | 同步纯显示投影、稳定回调转交及既有显示版本缓存；不新建业务状态机 |
| App→AppShell→子组件 | 外壳、列表、播放/歌词、页面控件、设置、分P与资料库内容；仅props/回调，独占动态绑定 |
| home/search/library-ui/video-pages/appearance/lyrics 等控制器 | 事件、请求/版本协调、输入端口、focus/几何/scroll/RAF/transitionend、系统及媒体副作用 |
| media-adapter、settings-adapter、runtime-api、mini host | 媒体、偏好与平台/IPC边界；audio写入只经已有适配器/命令 |
| Rust / 核心库 | 既有游客/WBI/yt-dlp、取消与代理、持久化、快捷键/窗口、watchdog；没有被前端收口重写 |

组件不自行访问 store/actions/invoke/window。非受控字段只在显式版本写值时更新，普通根提交不覆盖草稿。API Key 不进入模型、快照或props；输入值仅由控制器临时读取/清空。LibraryModalBody 的输入ref/同步名称更新保留，焦点仍由控制器执行。

## 浮层及原生部分

- PagesList 与 LibraryModalBody 已由 AppShell 的 VNode 子树生成，不再创建独立 renderer 或同步区域。外壳始终存在；内容由实际 modal/session 决定。generic 资料库内容序列化为空；关闭保留既有内容，重新打开才按 session.version 替换。同session输入与primary复用，忙态同步。
- 分P的 modal 投影变化生成新key，整批行替换。根在patch前记录焦点是否落在旧行或恢复按钮上，patch后同步转移到关闭按钮；首次打开的RAF仍由原控制器选择当前行/首行/关闭按钮。
- 设置、沉浸页和歌词隐藏时继续投影。打开/关闭的hidden、is-open、aria-hidden、RAF、transitionend、焦点与返回焦点保持，未用Vue Transition改变阶段。
- audio唯一且在宿主外；原生播放恢复capture监听、媒体身份保护、系统命令仍走commands/adapter。bindTrackActivation保留给现有特征测试，真实行使用生命周期会话，保证计时器、observer、拖拽与ref释放。
- 页面文案、导航与外壳由 app/shell-projection.ts 根据现有快照投影。app/shell-stages.ts 只保留动画阶段、侧栏几何和系统最大化的显示值，不建立第二个业务store。控制器保留原RAF/transitionend/焦点时序，通过 presentation-refresh.ts 请求公开render同步投影本地阶段。
- 主窗键盘与指针的轮廓样式由文档根 `data-pointer-focus` 切换。首次键盘输入后才注册指针监听，监听只更新 CSS 标记。
- 动态背景由 features/settings/components/DynamicBackground.vue 显示双层位图，切歌时进行500ms交叉淡化。设置浮层、资料库吸顶栏及迷你窗复用已生成的位图。dynamic-background.ts 将封面的3×2区域平均色扩展成96×54低频色场，在离屏完成高斯模糊、OKLab颜色调整和基于P90亮度的中性遮罩。主色彩度达到0.08时，遮罩后恢复适量彩度并保持线性亮度。
- 资料库吸顶栏使用 DynamicBackground.vue 的 sticky 包装提供视口对齐的背景。支持 CSS scroll-state 时只在吸顶状态显示背板及分隔线；不支持时始终覆盖同位背景，分隔线隐藏。布局及显示均由 Vue 和 CSS 负责。
- appearance-status只有SettingsPanel写入；shell投影按原settings文本实际变化与后续purgeStatus写入的先后保留可见值。重复相同外观文案不覆盖后来出现的清理结果，这与旧实现一致。
- 分P请求忙态与观察器data标记由pages-ui-state.ts保存节点关联的本地显示值，再进入稳定行props；每次仅受影响行变化。bindTrackActivation仍保留原生事件接线兼容接口，旧badge原生增删路径与注册表已删除；相关测试挂载真实TrackRow。

### 原生端口与精确例外

原44项静态查询中，24项静态查询退出（homeModeTabs只保留零项常量接口），19项改为组件ref回传，audio保留。main-window-dom.ts已删除。main-window-refs.ts中的19项均只读/事件用途，没有显示写入；C-1 移除空 homeModeTabs 接口及其零次监听循环。

| ref端口 | 保留理由 |
|---|---|
| `queueButton` | 队列入口 ref，仅关闭后 focus；click 由 PlaybackBar 的 Vue handler 安装 |
| `queueDrawer` | 常驻壳 ref，仅 transitionend 目标核验；关闭阶段由 Vue 投影 |
| `queueDrawerList` | 列表容器 ref，只查询 aria-current 子节点并由控制器 scrollIntoView 居中 |
| `queueDrawerClose` | 关闭按钮 ref，打开抽屉或清空后 focus |
| `queueDrawerClear`、`queueDrawerConfirm` | 清空入口及确认浮层 ref，仅用于焦点返回和确认内键盘焦点约束 |
| `searchResults` | 分页滚动几何与原生scroll监听 |
| `homeRankingError` | 推荐首页原生重试事件接线，切换首页模式后重新挂载时恢复接线 |
| `homeFeedBack`、`homeFeedCardOpen` | 打开栏目后聚焦返回按钮，返回首页后聚焦原栏目卡片 |
| `refreshRankingButton` | 显式刷新监听 |
| `homeHintInput` | 非受控草稿存在性降级；值经组件读写端口 |
| `homeHintApply` | Enter转发原生click，保留事件顺序 |
| `playbackBarNode` | ResizeObserver目标；已改名playbackBarNode |
| `playerPagesButton` | 打开分P的opener与返回焦点 |
| `resumePlayPauseButton` | capture恢复拦截、提示中心几何 |
| `favoritesList` | 收藏列表宿主身份与拖拽会话 |
| `playlistsList` | 目录宿主身份与拖拽会话 |
| `playlistTracks` | 歌单曲目宿主身份与拖拽会话 |
| `libraryModal` | 外壳事件、contains与焦点边界 |
| `closeLibraryModalButton` | 关闭事件接线 |
| `libraryModalBody` | 输入/primary焦点与select目标查询 |
| `pagesModal` | 外壳事件、contains与焦点边界 |
| `pagesModalRestoreAll` | 恢复全部事件与重绘焦点判定 |
| `pagesModalList` | 当前/首行焦点及滚动目标 |
| `pagesModalClose` | 关闭事件与重绘后焦点 |

搜索、首页提示、歌词与Key草稿由组件安装read/write闭包，恢复/清空是组件自己的非受控字段写入，不发input、不经过store或props传值。SettingsPanel的字段directive仅在显式版本变化时写value/checked；普通根提交保持草稿。控制器没有input.value写入。

| 允许保留的原生副作用 | 范围与理由 |
|---|---|
| 宿主外唯一audio、MediaSession | 原播放器及系统媒体接口；不得复制audio或监听 |
| html/body的dataset、属性与CSS变量 | 平台、主题、强调色、背景、侧栏宽度、窗口最大化、启动标记；不写应用树节点 |
| 原生窗口拖动/缩放、指针捕获 | 系统窗口行为，不属于组件界面投影 |
| 设置内联清除播放进度 | `appearance.ts` 在同步投影后从设置容器查询按钮，确认打开时聚焦取消，取消或清除结束后归还焦点 |
| focus/select、几何读取、scrollTop/scrollTo/scrollIntoView、observer | 保留原焦点与歌词居中算法；节点由ref或ref容器的当前子节点查询取得，controller执行 |
| 未挂载的Image/canvas | 封面采样与请求取消；不会进入Vue宿主，不是界面节点 |
| 组件内部的非受控输入directive/ref闭包 | 组件是唯一写入方；不绑定Key到快照/props，不在控制器写DOM |

控制器中剩余选择器只用于原有事件、焦点、测量和缺节点降级；不承担显示写入。守卫 scripts/vue/native-writes.ts 用TypeScript符号识别DOM/CSS写入，排除组件与两个根挂载适配器，例外按文件+完整表达式精确登记并拒绝失效登记。DOM写入别名同样被检查。

叠放封面的尺寸端口在 `ui/platform/cover-size.ts`。组件指令在挂载及更新后读取占位盒宽度和设备像素比，按档位请求缩略图。隐藏视图使用布局标称宽度，打开时复测。该端口只读，不注册尺寸监听。


## 测试结构与守卫

安装前用 Node 自带runner，依赖限内置/本地模块；安装后用精确登记的 `.dom.ts`，Vite编译实际App/SFC并由jsdom执行。`.test.ts`不能重复登记到DOM组。类型项目为主窗vue-tsc、mini vue-tsc / node tsc及SFC fixture，均零诊断；依赖精确锁定。

旧useAppState/createSyncRegion及其专用fixture/守卫、冷编译替身、vueRendererImports、classic全局变量冲突/allowedLets、空sourceSlice例外表已经退出。标准ESM由TypeScript/Vue/Vite检查；局部函数单测仍用行号保持的类型/模块擦除helper，它不是产品模块语法白名单。共享注释/字符串扫描器直接定义在helper，不再从已删除守卫文件动态提取。

controller-context 用真实冻结store/actions与显式场景准备；保留的断言别名只读当前快照，没有业务调用/事件/Promise的进入退出回填，也不包装事件监听器或Promise。真实DOM测试直接挂App；控制器单元测试的原生输出端口复用实际纯投影，不能复制产品业务实现。

C1 的 `library-entry.ts` 登记为无 DOM 的纯资料库转换模块。`collection` 切片承载当前完整快照、引用 entryId、刷新版本与快照回退标志；同 id 的在途请求由 actions 私有 Promise Map 合并。CollectionToolbar 只接只读切片与稳定回调；合集行复用 TrackRow，不登记 BV/分P观察端口。资料库控制器在调用现有 playListItem 前过滤合集并换算索引，队列状态机与取流链路不变。新增 DOM 用例与纯模块已同步登记到测试组、类型项目和原有守卫；未新增原生写入例外，G0 保持 193/140。

| 保留的保护 | 覆盖/反例 |
|---|---|
| 组件隔离、runtime-only与零eval | scripts/vue/check.ts内置反例；javascript-guard.ts内置AST反例 |
| 类型、命令、DOM id、ESM源文件与测试分组 | typecheck、command-contract、dom-assertions、typescript-source及vue-toolchain测试 |
| 不可变/纯状态/写入归属 | state-architecture及各领域architecture，含别名/集合/平台访问/时钟反例；真实store冻结测试 |
| 同步渲染、最先订阅、audio宿主外 | application-store、root-shell.dom、playback-tree.dom及真实列表/浮层行为测试 |
| G0、HTML精确比较、平台产物一致、开发入口 | verify:dist及其内置错误脚本/标签反例，real-module-startup来源与覆盖探针 |
| 安全隐私与固化边界 | settings-privacy、备份/Rust日志隐私、media-volume-ownership、播放控制/请求/会话/mini宿主守卫 |

G0 当前199条、首个trackchange索引155，Git/LF SHA256 `d73c88d40e8f9f1d0b49f002ae3eec2926024f17abe354f7f8dd6ece215d4c4b`。C-1 从201/156仅删除隐藏面板不透明度滑块的1条 input 和本地音乐导航项的1条 click，完整 IPC 与跨窗同步逐条相同。Q-3b 仅新增 #queue-position 的1条授权 click，剔除后与200/155旧序列逐条相同，完整 IPC/跨窗同步也已逐条核对。本轮进度条修复经用户批准，仅为两个滑条各新增 pointerup / pointercancel / lostpointercapture，共6条监听；剔除这6条后与此前194/149序列完全一致。每批verify，重建审批保留；播放/请求/trackchange/媒体监听/四项IPC listen/跨窗同步投影必须相同。UI-0 获批仅删除原独立角色控制器的9条监听，其余事件序列与完整启动 IPC/跨窗同步逐条相同；旧 fixture 已仓库外归档。

旧 G0 fixture 以 Git 历史为准，不另行存档。G0 变更的报告写明新旧条数、首个 trackchange 索引与 SHA256。

列宽文档根写入端口、设置初始化和历史监听登记见 [列宽与 G0 登记](design/track-columns.md)。当前端口更新四项固定列的文档根 CSS 变量。表头 ARIA 由 Vue 管理，调整列宽时列表零重绘。

## 验证与交付

第二、三档本地全量验收：Node→npm ci→DOM→typecheck→verify:dist；改Rust才加fmt/build/test。档位见 [AGENTS.md「CI 分档」](../AGENTS.md#ci-分档)。只对新竞态、启动可靠性、安全边界做定向变异。守卫改动跑对应canary，阶段完整回归跑全部保留项：错误JS/CJS、any/类型/id/命令契约、缺窗口初始化、纯状态/时钟/快照写入、越界媒体写入/模拟click/宿主DOM读取/旧桥接、命令端口类型、提示写权、启动求值、副作用/IPC、Vue平台/props/readonly/SFC导入、测试分组、eval/new Function；已删除设施的canary随之退役。

F8最终回归及发布前做Node22.18.0/22.23.3、CRLF、全部保留canary、双平台CI及Windows/Mac全应用手测。相同机器构建darwin配置仅证明产物一致，不能当Mac手测。真实窗口性能记录20秒根渲染平均/P95及纯进度列表/行重绘，不设数值门槛；策略拦截则交付可运行脚本，不绕过。

报告直接在回复中简洁展示，列删除规模、接线短表、待手测项及 GitHub 操作次数，并按档位列适用的 CI 链接。Codex 的提交、功能分支、推送、只读查看 CI 和报告“可合并”的时机均按 [AGENTS.md「CI 分档」](../AGENTS.md#ci-分档) 执行。由用户本地执行 `git merge --squash`，每批在 master 上只留一条提交。推送 master、删除分支和 PR 操作均由用户执行，具体分支命名及 Git 权限以 AGENTS.md 为准。

## 迷你窗同步根与产物隔离

`ui/mini.ts` 调用 `mini/window-controller.ts`；控制器先通过 `mini/root-mount.ts` 清理body静态占位并公开render首帧，再读取五个测量/焦点端口。每次mini-player-state到达及全文展开/关闭等本地变化都同步render，不依赖nextTick/watch/RAF合批。RAF仍只用于标题实际溢出测量与原有动画重启；命令处理函数在原先绑定阶段才生效。两个就绪通道都在首次渲染之后，位置恢复/移动持久化/卸载刷新和失败恢复沿用原控制器流程。

迷你窗组件独占标题、封面、控制按钮、提示、滚动class/style的显示写权；documentElement上的主题和强调色变量仍由窗口控制器同步应用，保证原来的:root CSS与跨平台透明窗口不变。原生拖动、焦点、测量、IPC和存储不进入组件。`scripts/typecheck/check.ts` 对mini也使用官方vue-tsc，覆盖真实SFC。

`vite.config.ts` 的主构建只处理index；`scripts/vite/mini-bundle.ts` 独立构建mini模块并将产物合入同一目录，Vue各自内联，两个入口都不允许静态/动态公共chunk。mini.js退役，mini.html只将原脚本改为module入口，其余源结构及CSS保持；verify:dist继续精确比HTML、双平台字节、G0与AST，缺文件反例改为迷你窗模块。F7主窗产物与G1逐字节核对，不重建193/140的G0。F8完成了主窗剩余写入交接，主窗与迷你窗均由各自Vue根独占界面写权。

### UI-4：迷你窗主题参数同步

`mini-player-projection.ts` 仅在背景图主题追加背景路径/暗化值，在动态主题追加由host调用 `readDynamicPalette()` 后传入纯投影的三色；无Key或业务播放地址。`subscribeMiniPlayerTheme` 复用原store订阅和原RAF发布合并，并在窗口就绪后订阅动态背景的本地展示通知；关闭/卸载同时取消。动态取色完成只通知展示消费者，不改store提交与FIX-1根渲染。主窗没有新增DOM或IPC监听，G0保持193/149。UI-5迷你窗复用DynamicBackground展示组件与三色字段，仅在迷你窗添加visibilitychange暂停动画，卸载时移除，不改主窗接线。

mini窗口控制器使用已有 `load_background_image` command读图，不需要asset协议权限；路径或背景版本变化清空旧图并用请求版本号丢弃迟到结果。SFC独占背景CSS变量与装饰层，documentElement主题仍是原生登记端口，完整表达式白名单仅把原深/浅映射扩展为四主题，不增加写入面。新增测试覆盖图片乱序完成、暗化/配色变量与原通道合并。

### UI-6b 图片整窗方案端口

settings-view.ts 沿既有回调将外观状态交给 dynamic-background.ts，不新增启动监听、store字段或存储。复用96px离屏采样，仅图片变更时计算裁剪后整图Lavg并按.50/.42滞回选方案（首次.46）；滑块只更新显示模式和有效遮罩。整窗方案与低/高档模式投影到documentElement的imageScheme/imageMode两个data端口，精确登记native-writes并配宿主写入反例。低于55%时保留四区缓存自适应，Vue只在该阶段绑定data-image-region-scheme；高档不绑定区域属性。光晕计算与属性已删除。presentation旁路仍沿FIX-1现有入口，不修改根渲染循环。

迷你窗复用既有主题同步通道，在image主题负载增加非持久化imageScheme。图片解码完成后通知既有背景订阅者，方案变更仍由原帧合并发送，不新增通道/监听。迷你窗Vue根按负载绑定方案与显示档位，和主窗使用同一专用前景/遮罩公式；非image负载结构不变。离屏读图失败和迟到结果仍受版本号保护。

### UI-6 浮层与列宽原生端口

AppShell装配稳定observeFloatingSurface回调，FloatingBackdrop以typed ref交回自己的节点。几何控制器仅观察parentElement，以同一个捕获阶段scroll监听处理自身及正文后代滚动并调用既有refreshPresentation；不提交store、不改FIX-1、不新增启动阶段。背景装饰只在浮层打开时挂载，隐藏时清理；浮层背板相对已定位的宿主绝对定位，裁剪为宿主可绘制区域；即使祖先带单位 transform，也不会用视口 inset 裁宿主坐标。测量后由 Vue 投影视口背景偏移与可见性，不再单独采样前景，也不由控制器写宿主。交互式主题切换准备离屏图片/封面后同步提交，html 的 theme-switching 类只保留一次绘制，启动初态沿用同步入口。新增条件ResizeObserver和局部scroll经UI-6单项授权；dark启动未挂载背景，G0事件不增减。Image/canvas离屏端口未新增。

UI-12 起，track-columns.ts 读取所选固定列的实际宽度作为拖动起点，复用指针捕获、表头委托事件及拖动期间的 window 监听。松开后保存所选列，沿用既有偏好格式。标题和其他列的宽度由共享 CSS 模板计算。

搜索页激活后绑定历史输入与关闭事件。再次点击当前搜索侧栏项时，由搜索控制器将结果容器的 `scrollTop` 置为 0，并同步分页滚动基准。

FloatingBackdrop仅为公开Vue生命周期/ref导入新增一条精确vueImports登记；未放宽其他SFC的导入或原生写权。

播放栏音质菜单沿用该浮层端口；仅展开时以 playerQualityRefs 中的 button/menu typed ref 读取几何、contains 与选项焦点。root-playback.ts 在打开期间安装 document click/keydown 和 window resize，关闭配对移除；焦点操作仍属于控制器。菜单在 AppShell 独立渲染，FloatingBackdrop 复用原 ResizeObserver，质量浮层只新增一个几何查询条目，无原生显示写入或启动监听。菜单只调用既有音质设置 action，不进入播放/取流状态机，迷你窗不变，G0 保持193/149。

### Q-3b 播放队列抽屉

QueueDrawer/QueueDrawerRow 仅接稳定显示模型、回调、typed ref 与主题投影。queue-drawer-view 缓存 queue 引用、currentIndex 与本地阶段；同引用的纯进度提交跳过抽屉，父索引变化复用其他行模型。展开状态只在行组件本地，子项只读。app/main.ts 后置接线既有 playQueueIndex；playback-core.ts 仅新增导出，函数实现、队列算法、Rust、IPC 合同与 mini 源码均不改。

queue-drawer.ts 沿 shell-stages 的本地 hidden/open + refreshPresentation 模式维护阶段，RAF/transitionend、focus/scrollIntoView 和打开期间 capture keydown 均归控制器。仅入口 click 在启动安装，关闭/过渡 handler 随可见阶段由 Vue 安装；Esc 在设置/资料库/分P模态任一未隐藏时不消费；无外部点击关闭。四个 ref 均无原生显示写入，现有 native-writes 守卫不需新增例外或放宽。FloatingBackdrop 仅抽屉 open 且 image/dynamic 时挂载，复用原 ResizeObserver 生命周期；dynamic-background 浮层几何清单新增 queue: #queue-drawer。

### UI-B1 基础控件端口

设置和合集的下拉框由主窗共享的 DsSelect 渲染。它把只读选项和当前值传给 Reka Select，通过类型化回调提交选值。触发器和下拉项使用 Vue 公开 h 构造，随应用快照同步投影。列表由 SelectPortal 挂到 body，展开期间的定位、焦点和临时监听由 Reka 管理。设置页主题分段的方向键把事件交给外观控制器，由控制器移动焦点并调用既有主题切换入口。

设置投影在 documentElement 写入 --ds-accent、--ds-ink、背景图区域用的 --ds-ink-light 及兼容的 --accent-r/g/b。根节点现有观察器同时观察 data-theme 和 data-image-scheme。迷你窗在原主题消息收到后从现有 RGB 字段识别预设，并按窗口当前亮暗方案写入根节点颜色。两窗的原生写入按完整表达式登记，迷你窗独立构建。
