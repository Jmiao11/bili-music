# 前端架构

两个窗口的界面全部由 Vue 渲染。主窗口为单一 Vue 组件树，Rust 保持取流、代理、持久化与系统窗口职责。迷你窗由独立的 `ui/mini.ts` 模块入口与 `ui/mini/components/MiniApp.vue` 根组件同步渲染，主窗侧宿主发布契约保持。长期约束见 [AGENTS](../AGENTS.md)，功能定位见 [改功能指南](where-to-change.md)。

## 目录约定

HTML直接引用的 `index.html`、`mini.html`、`app.ts`、`mini.ts`、`styles.css`、`mini.css` 留在 `ui/` 根目录，不改变HTML及构建产物路径。启动/外壳与跨页接线在 `ui/app/`，组合store在 `ui/store/`，平台和DOM/草稿端口在 `ui/platform/`，迷你窗宿主在 `ui/mini/`。新功能放 `ui/features/<功能>/`，同域state、控制器、投影与组件相邻；跨功能共用放 `ui/shared/` 或独立功能目录（曲目行在 `ui/features/tracks/`）。功能内部默认平铺，文件较多再设 `components/`；不引入路径别名。`store/app-state.ts`仍是原有组合工厂，`app/root-controls.ts`与`app/root-modals.ts`因跨功能接线留在app，不为目录拆实现。

## 启动与同步边界

启动时主题、音量和背景滑块通过 `readSettingsPreference` 读取。本地存储受限时沿用默认值，主窗按原顺序完成同步初始化后只发一次 ready。迷你窗在读写时才访问 `window.localStorage`，即使属性本身不可用，也能按默认位置、尺寸和歌词开关完成握手。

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

资料库读取失败时保留最近一次成功的列表和索引，喜欢和删除仍只提交单项命令。重读期间已更新的集合不被旧结果覆盖。歌单弹窗的异步回调按会话版本更新界面，旧请求完成时不能关闭新弹窗。

创建歌单后，在返回列表中只识别本次请求前没有、且名称与提交值一致的歌单。同名时选创建时间最新的一个。无法确认时提示失败，不执行后续加入操作。

- PagesList 与 LibraryModalBody 已由 AppShell 的 VNode 子树生成，不再创建独立 renderer 或同步区域。外壳始终存在；内容由实际 modal/session 决定。generic 资料库内容序列化为空；关闭保留既有内容，重新打开才按 session.version 替换。同session输入与primary复用，忙态同步。
- 分P的 modal 投影变化生成新key，整批行替换。根在patch前记录焦点是否落在旧行或恢复按钮上，patch后同步转移到关闭按钮；首次打开的RAF仍由原控制器选择当前行/首行/关闭按钮。
- 设置、沉浸页和歌词隐藏时继续投影。打开/关闭的hidden、is-open、aria-hidden、RAF、transitionend、焦点与返回焦点保持，未用Vue Transition改变阶段。
- audio唯一且在宿主外；原生播放恢复capture监听、媒体身份保护、系统命令仍走commands/adapter。bindTrackActivation保留给现有特征测试，真实行使用生命周期会话，保证计时器、observer、拖拽与ref释放。
- 页面文案、导航与外壳由 app/shell-projection.ts 根据现有快照投影。app/shell-stages.ts 只保留动画阶段、侧栏几何和系统最大化的显示值，不建立第二个业务store。控制器保留原RAF/transitionend/焦点时序，通过 presentation-refresh.ts 请求公开render同步投影本地阶段。
- 主窗键盘与指针的轮廓样式由文档根 `data-pointer-focus` 切换。首次键盘输入后才注册指针监听，监听只更新 CSS 标记。
- 动态背景由 features/settings/components/DynamicBackground.vue 显示双层位图，切歌时进行500ms交叉淡化。设置浮层、资料库吸顶栏及迷你窗复用已生成的位图。dynamic-background.ts 的 `renderCoverField` 把封面缩成 36×23 网格，在 OKLab 里算出适合文字的底图，再放大成位图。动态主题的主界面（`main`）和沉浸页（`dynamic`）共用[同一套算法](ui-spec.md#动态背景)，只是位图大小不同；其他主题的沉浸页和动态主题的全屏视频用 `light`、`dark`。
- 资料库吸顶栏使用 DynamicBackground.vue 的 sticky 包装提供视口对齐的背景。支持 CSS scroll-state 时只在吸顶状态显示背板及分隔线；不支持时始终覆盖同位背景，分隔线隐藏。布局及显示均由 Vue 和 CSS 负责。
- appearance-status只有SettingsPanel写入；shell投影按原settings文本实际变化与后续purgeStatus写入的先后保留可见值。重复相同外观文案不覆盖后来出现的清理结果，这与旧实现一致。
- 长列表所在视图隐藏时高度为 0，`virtual-window.ts` 保留原有范围，不得退回整表渲染。滚动期间按缓存的行高和列表起点计算范围，不写滚动位置。滚动区、列表或上方页头尺寸变化时重新测量。
- 分 P 缓存按批一次写入 store。仅数量变化时，`projectRows` 按批次和 BV 更新对应行，同一视频出现多次也一起更新。隐藏的列表错过多批变化后，恢复时按最新快照重新投影。
- `<html data-window-hidden>` 只由 `window-controls.ts` 写入，来源是主窗最小化和迷你窗开关；WebView2 在这两种情况下 `document.hidden` 仍为 false，持续动画和逐帧任务须看这个标志。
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
| `homeViewport` | 首页控制器进入栏目或频道详情前读取首页滚动位置，进入详情时滚到顶部，返回时恢复位置 |
| `homeFeedBack`、`homeFeedCardOpen`、`channelOpen`、`channelPreview` | 打开栏目或音乐频道详情后聚焦返回按钮，返回首页后聚焦原栏目或频道入口；`channelPreview` 只读用于视口相交按需加载默认音乐频道 |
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

顶栏即时搜索由 HeaderSearchPopover 的 bindDraft 回传输入框及写入端口，控制器负责焦点与显式清空、选词，结果重绘时保留输入法草稿。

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

文件夹封面的尺寸端口在 `ui/platform/cover-size.ts`。组件指令在挂载及更新后读取占位盒宽度和设备像素比，按档位请求缩略图。隐藏视图使用布局标称宽度，打开时复测。该端口只读，不注册尺寸监听。


## 安卓播放

声音在播放服务里，页面上的 `#audio` 从不加载。`platform/remote-audio.ts` 把这个元素的 `currentTime`、`paused`、`play()` 等换成播放服务的状态，照常派发 `timeupdate`、`play`、`pause`，所以进度条、歌词和 `media-adapter` 不分平台。不派发 `ended` 和 `error`：切歌和出错由播放服务处理。

- `features/playback/remote-playback.ts` 的 `remote(指令)` 在安卓上发给播放服务并返回 true，电脑上返回 false、照常往下走。`playback-core.ts` 的每个播放入口开头都先问它。
- 队列只在 `queueRevision` 变化时整份取一次，换进 store 后走和电脑一样的换歌通知。界面不提前改队列。
- 它不能被 `root-mount.ts` 挂载之前就加载的模块引用，否则启动顺序会变；队列抽屉通过 `installQueueDrawerPlayback` 的端口调用。

## 手机端

手机端不是另一套前端。触屏系统上和电脑的窄窗口里 `app/mobile-nav.ts` 开始工作；电脑的宽窗口它什么都不做，`mobile` 为空，手机专用的组件也不渲染。

- **两个判断不要混用**，都在 `platform/viewport.ts`：`isMobile()` 是操作方式（页面栈、手势、抽屉），触屏系统一直为真；`isNarrow()` 是版式，只看窗口宽度。组件里要按版式分支的看 `mobile.wide`。
- **样式只写电脑的分界**（760、980）。触屏系统启动时，`platform/touch-styles.ts` 把它们换成触屏的分界（外壳和播放页 899，`index.html` 里写了 `data-touch-narrow` 的样式表 599），并把 `:hover` 换成 `:active`，已加载的表直接修改 `sheet.media`，避免部分 WebView 在改 `link.media` 时静默替换整张表。迟到或重新加载的表在 `load` 时换算，转屏只用浏览器的媒体查询。所以新样式不要用别的宽度分界，也不要在触屏的样式里依赖悬停。`tablet.css` 和 `touch.css` 只在触屏系统载入。
- **转屏不重建页面。** 横竖屏是同一批节点，只有版式变。滚动位置由 `app/page-anchor.ts` 记住读到的那一处，换完版式在同一帧里放回原来的高度；长列表按行号找，不按像素。

- **当前在哪一页仍由 store 决定。** 导航从快照推出一个「页面键」（`home:ranking`、`playlist:<id>`、`settings:playback`……），再按键的变化维护每一格的页面栈。所以桌面已有的入口（点歌单、去设置、从首页去搜索）不用改，手机上自然变成推入一页。打开某一页也只走已有的入口，见 `app/mobile-routes.ts`。
- **转场复用页面节点。** 渲染前记录原页面和滚动位置，同一轮提交后按最终页面键决定转场。不同 section 直接叠放原节点，离场页保留 hidden，临时用 data-slide 保持排版，用 inert 隔离输入，结束或中断后解除。共用 section 的栏目或已卸载的合集只移动当前页。触屏按下「我喜欢的」、返回或播放条时借用 data-slide 预排隐藏的目标页，滑动或取消时释放，不导航也不取数据。点击和松手都用 Web Animations 播放弹簧轨迹。离场页保留搜索栏和返回标题，避免列表在滑出前跳动。
- **合集**切走时会关闭，切回来用 `collection.resume` 恢复成离开时的样子，连同原来的版本号（正在播放的高亮靠它认出是同一次打开），不重新请求。版本号会重复出现，所以每次加载另有序号，只认最新一次；离开时没加载完的那一页，请求还在路上就接着等，照样接进播放队列。
- **动画期间少惊动页面。** 每帧都变的 CSS 变量要注册成不继承，否则整页元素跟着重算；底图这类很长的行内样式用 `v-memo` 或字符串，Vue 每次更新都会重写对象写法的样式。
- **系统返回键**：安卓的 `MainActivity` 每次发一个 `bili-back` 事件直接问网页，网页关掉了一层就拦下，没拦就退到后台。不靠浏览历史，因为 WebView 会跳过没有点击时加进去的记录。关闭顺序在 `closeTopLayer`，横竖屏相同。
- **安全区**：网页在所有宽度都自己留白。`MainActivity` 把状态栏、手势条和系统手势占用的边缘写成 `--safe-*`、`--edge-*`，左右刘海和键盘由它直接让开。
- **系统字号**：WebView 只放大文字，`platform/text-scale.ts` 量出倍数写成 `--text-scale`，用法见 `mobile.css` 开头。
- **流畅**：触屏上把宽度查询放在不跟手平移的内部组件上，所有主题只在导航和播放条边缘做渐隐。纯色主题直接画渐变，动态和背景图主题复用吸顶栏的底图，蒙版和动态色场的混合层只覆盖上下两条窄边。支持 `field-sizing: content` 的内核切走首页或资料库总页时用 `content-visibility: hidden` 保留排版。旧内核沿用 `hidden`，避免 Chromium 114 打开页面时崩溃。回到首页时按资料库、播放记录和推荐列表的引用复用去重结果，七天内的记录发生变化也会重算。触屏列表超过 18 行就按视口估算首屏，前后最多各缓冲六行，每六行换一批。分 P 排队和出队不刷新界面，实际开始请求和收到结果仍提交到 store。叠放封面用 ResizeObserver 在排版后选尺寸。安卓的资料库在首次载入、实际变更、同步和播放日志合并时更新，切页不重复读取已载入的资料。触屏横竖屏都移动原画面，弹幕在展开结束后再挂载。安卓系统进度由 Media3 发布，网页正常报时时服务心跳只校准时钟。播放进度不变更底层页面投影时，`AppShell` 用 `v-memo` 跳过这些页面。触屏打开播放页后，底层主区域用 `aria-hidden`、焦点重定向和透明点击拦截层隔离，避免切换长列表的 `inert`。标签栏和播放条保留 `inert`。触屏上不做实时模糊，背景图先缩小模糊成一张静态图。样式里慎用 `:has(…) 标签名`：它会让页面上任何文字变化都重算全部同名标签；列表的列宽不用容器单位（`cqi`），否则滚动时每行都重新排版。

| 文件 | 内容 |
| --- | --- |
| `platform/viewport.ts` | 触屏系统和版式宽度的唯一判断 |
| `platform/touch-styles.ts` | 触屏系统上换算样式表的分界和悬停 |
| `app/page-anchor.ts` | 换版式后保住滚动位置 |
| `shared/drag.ts` | 跟手拖动：认准方向再接管，松手给出速度；系统手势占用的边缘不接管；被系统取消时走 `cancel`，和松手分开 |
| `shared/spring.ts` | 弹簧值，`drag` 跟手，`to(目标, 速度)` 接着惯性走 |
| `shared/sheet.ts` | 底部抽屉：`v-sheet` 处理下拉收起和立即卸载时的退场 |
| `shared/row-gestures.ts` | 列表左滑和把手排序；排序松手后走列表原有的拖放流程 |
| `features/immersive/player-sheet.ts` | 播放页展开进度，横竖版共用，播放条和播放页推的是同一个值 |
| `features/playback/neighbors.ts` | 只读队列，给出说得准的相邻歌曲 |

触屏翻页和播放页的几何在手势开始和布局改变时测量。跟手时直接写 `transform` 和 `opacity`，松手或点击时把这两种属性交给浏览器插值。中途反向时按同一组关键帧接手，只有当前动画的结束回调可以收尾。电脑窄窗和桌面侧栏仍走原来的实时弹簧。

`npm run preview:mobile` 用合成数据打开手机和平板预览，默认按触屏系统显示，也可以换成电脑窄窗口，代码在 `scripts/preview/`，不进构建产物。新增命令时，预览里没有准备的命令会报「预览里用不了这个功能」，需要时在 `mock.ts` 里补一条。

## 测试结构与守卫

安装前用 Node 自带runner，依赖限内置/本地模块；安装后用精确登记的 `.dom.ts`，Vite编译实际App/SFC并由jsdom执行。`.test.ts`不能重复登记到DOM组。类型项目为主窗vue-tsc、mini vue-tsc / node tsc及SFC fixture，均零诊断；依赖精确锁定。

旧useAppState/createSyncRegion及其专用fixture/守卫、冷编译替身、vueRendererImports、classic全局变量冲突/allowedLets、空sourceSlice例外表已经退出。标准ESM由TypeScript/Vue/Vite检查；局部函数单测仍用行号保持的类型/模块擦除helper，它不是产品模块语法白名单。共享注释/字符串扫描器直接定义在helper，不再从已删除守卫文件动态提取。

controller-context 用真实冻结store/actions与显式场景准备；保留的断言别名只读当前快照，没有业务调用/事件/Promise的进入退出回填，也不包装事件监听器或Promise。真实DOM测试直接挂App；控制器单元测试的原生输出端口复用实际纯投影，不能复制产品业务实现。

C1 的 `library-entry.ts` 登记为无 DOM 的纯资料库转换模块。`collection` 切片承载当前完整快照、引用 entryId、刷新版本与快照回退标志；同 id 的在途请求由 actions 私有 Promise Map 合并。CollectionToolbar 只接只读切片与稳定回调；合集行复用 TrackRow，不登记 BV/分P观察端口。资料库控制器在调用现有 playListItem 前过滤合集并换算索引，队列状态机与取流链路不变。新增 DOM 用例与纯模块已同步登记到测试组、类型项目和原有守卫，未新增原生写入例外。

| 保留的保护 | 覆盖/反例 |
|---|---|
| 组件隔离、runtime-only与零eval | scripts/vue/check.ts内置反例；javascript-guard.ts内置AST反例 |
| 类型、命令、DOM id、ESM源文件与测试分组 | typecheck、command-contract、dom-assertions、typescript-source及vue-toolchain测试 |
| 不可变/纯状态/写入归属 | state-architecture及各领域architecture，含别名/集合/平台访问/时钟反例；真实store冻结测试 |
| 同步渲染、最先订阅、audio宿主外 | application-store、root-shell.dom、playback-tree.dom及真实列表/浮层行为测试 |
| G0、HTML精确比较、平台产物一致、开发入口 | verify:dist及其内置错误脚本/标签反例，real-module-startup来源与覆盖探针 |
| 安全隐私与固化边界 | settings-privacy、备份/Rust日志隐私、media-volume-ownership、播放控制/请求/会话/mini宿主守卫 |

G0 的当前基线由 [启动 fixture](../tests/fixtures/playback-startup-installation.json) 定义。当前基线为 517 条、首个 `trackchange` 的零基索引 243，Git/LF SHA256 为 `29e9838a7c918f85ca252c1e0dff899208594f40bd8ea68016a52782016128b6`（相对上一版：只新增 1 条 `window.desktopShell` 赋值，供 Rust 通知关闭、退出和窗口显隐，没有新增监听；原有 516 条按原顺序全部保留）。`verify:dist` 和 `playback-startup-installation.dom.ts` 都将去掉调试栈的真实启动序列与同一 fixture 比较。基线变更审批与验收范围见 [AGENTS.md](../AGENTS.md#验收与审批)。

列宽展示和设置初始化见[列宽规格](design/track-columns.md)。表头 ARIA 由 Vue 管理，拖动只投影文档根变量并刷新表头。

## 迷你窗同步根与产物隔离

`ui/mini.ts` 调用 `mini/window-controller.ts`；控制器先通过 `mini/root-mount.ts` 清理body静态占位并公开render首帧，再读取五个测量/焦点端口。每次mini-player-state到达及全文展开/关闭等本地变化都同步render，不依赖nextTick/watch/RAF合批。RAF仍只用于标题实际溢出测量与原有动画重启；命令处理函数在原先绑定阶段才生效。两个就绪通道都在首次渲染之后，位置恢复/移动持久化/卸载刷新和失败恢复沿用原控制器流程。

迷你窗组件独占标题、封面、控制按钮、提示、滚动class/style的显示写权；documentElement上的主题和强调色变量仍由窗口控制器同步应用，保证原来的:root CSS与跨平台透明窗口不变。原生拖动、焦点、测量、IPC和存储不进入组件。`scripts/typecheck/check.ts` 对mini也使用官方vue-tsc，覆盖真实SFC。

`vite.config.ts` 的主构建只处理index；`scripts/vite/mini-bundle.ts` 独立构建mini模块并将产物合入同一目录，Vue各自内联，两个入口都不允许静态/动态公共chunk。mini.js退役，mini.html只将原脚本改为module入口，其余源结构及CSS保持；verify:dist继续精确比HTML、双平台字节、G0与AST，缺文件反例改为迷你窗模块。主窗与迷你窗均由各自的 Vue 根独占界面写权。

### UI-4：迷你窗主题参数同步

`mini-player-projection.ts` 仅在背景图主题追加背景路径/暗化值，在动态主题追加既有的颜色及封面场景投影；无Key或业务播放地址。`subscribeMiniPlayerTheme` 复用原store订阅和原RAF发布合并，并在窗口就绪后订阅动态背景的本地展示通知；关闭/卸载同时取消。动态取色完成只通知展示消费者，不改store提交与FIX-1根渲染。

迷你窗的外观只跟封面走，不使用上述主题字段，也不读取背景图。`MiniApp.vue` 用主窗共用的 `CoverStrip.vue` 和 `cover-colors.ts` 自己取色，所以载荷没有增加字段。`CoverStrip` 上的 `v-sync` 让插槽内容随每次 render 同步更新，不能去掉。

### UI-6b 图片整窗方案端口

`settings-adapter.ts` 将命令返回的 data URL 转换为 Blob 地址，store 仅保留该地址和元数据。`settings-view.ts` 把外观状态交给 `dynamic-background.ts`，复用已解码的原图和 96px 离屏采样。触屏小图用 `toBlob` 异步编码。两种图都先解码再替换 CSS 地址，随后释放旧地址，迟到结果直接释放。恢复默认同时清除代表色、亮度滞回和区域前景。

滑块的临时预览由设置组件按帧合并，按[界面规则](ui-spec.md#设置与浮层)提交最终值。仅拖动期间监听结束和离开事件，不新增启动监听。整窗方案和模式通过根节点 `imageScheme`、`imageMode` 投影，区域前景由 Vue 绑定，阈值见[背景图整窗方案](ui-spec.md#背景图整窗方案与低档适配)。

迷你窗复用既有主题同步通道，在image主题负载增加非持久化imageScheme。图片解码完成后通知既有背景订阅者，方案变更仍由原帧合并发送，不新增通道/监听。迷你窗Vue根按负载绑定方案与显示档位，和主窗使用同一专用前景/遮罩公式；非image负载结构不变。离屏读图失败和迟到结果仍受版本号保护。

### 浮层与列宽原生端口

浮层用不透明底色，不测量几何，也不挂背景副本。交互式主题切换准备离屏图片/封面后同步提交，html 的 theme-switching 类只保留一次绘制，启动初态沿用同步入口。

封面取色在 `cover-colors.ts`：对 320px 封面离屏采样一次，把播放栏、浮层和沉浸页要用的颜色写到文档根变量；迟到的结果丢弃，取不到时清空变量。写入点登记在 native-writes。

UI-12 起，track-columns.ts 读取所选固定列的实际宽度作为拖动起点，复用指针捕获、表头委托事件及拖动期间的 window 监听。松开后保存所选列，沿用既有偏好格式。标题和其他列的宽度由共享 CSS 模板计算。

搜索页激活后绑定历史输入与关闭事件。再次点击当前搜索侧栏项时，由搜索控制器将结果容器的 `scrollTop` 置为 0，并同步分页滚动基准。

操作菜单统一由 `DsMenu` 承接 Reka UI：按钮触发用 DropdownMenu 并以按钮元素为锚点，右键用 ContextMenu 并以指针坐标为锚点。定位、翻转、边界避让、键盘导航和外部点击由 Reka 处理。`DsMenu` 只负责打开时聚焦、关闭时同步归还焦点，以及触发位置随列表滚走时收起。`track-context-menu.ts` 与 `playbackDisplay.audioQualityMenu` 只保存打开状态，不保存坐标。音质菜单只调用既有音质设置 action，不进入播放/取流状态机。

### Q-3b 播放队列抽屉

QueueDrawer/QueueDrawerRow 仅接稳定显示模型、回调、typed ref 与主题投影。queue-drawer-view 缓存 queue 引用、currentIndex 与本地阶段；同引用的纯进度提交跳过抽屉，父索引变化复用其他行模型。触屏队列关闭后只保留上次挂载的虚拟窗口，队列行或当前曲目改变时释放。展开状态只在行组件本地，子项只读。app/main.ts 后置接线既有 playQueueIndex；playback-core.ts 仅新增导出，函数实现、队列算法、Rust、IPC 合同与 mini 源码均不改。

queue-drawer.ts 沿 shell-stages 的本地 hidden/open + refreshPresentation 模式维护阶段，RAF/transitionend、focus/scrollIntoView 和打开期间 capture keydown 均归控制器。仅入口 click 在启动安装，关闭/过渡 handler 随可见阶段由 Vue 安装；Esc 在设置/资料库/分P模态任一未隐藏时不消费；无外部点击关闭。四个 ref 均无原生显示写入，现有 native-writes 守卫不需新增例外或放宽。抽屉直接显示整窗背景，图片低遮罩时按当前抽屉目标区域投影前景。

### UI-B1 基础控件端口

设置和合集的下拉框由主窗共享的 DsSelect 渲染。它把只读选项和当前值传给 Reka Select，通过类型化回调提交选值。触发器和下拉项使用 Vue 公开 h 构造，随应用快照同步投影。列表由 SelectPortal 挂到 body，展开期间的定位、焦点和临时监听由 Reka 管理。设置页主题分段的方向键把事件交给外观控制器，由控制器移动焦点并调用既有主题切换入口。

设置投影在 documentElement 写入 --ds-accent、--ds-ink、背景图区域用的 --ds-ink-light 及兼容的 --accent-r/g/b。根节点现有观察器同时观察 data-theme 和 data-image-scheme。迷你窗在原主题消息收到后从现有 RGB 字段识别预设，并按窗口当前亮暗方案写入根节点颜色。两窗的原生写入按完整表达式登记，迷你窗独立构建。
