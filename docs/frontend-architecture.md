# 前端架构

主窗和迷你窗都由 Vue 渲染，各是一棵独立的组件树。本文讲分层、同步边界、原生端口的例外和守卫；要找某个功能的入口，看[改功能指南](where-to-change.md)。

## 目录

- `index.html`、`mini.html`、`app.ts`、`mini.ts`、`styles.css`、`mini.css` 留在 `ui/` 根目录，路径不变。
- `app/` 是启动、外壳和跨页接线，`store/` 是组合 store，`platform/` 是平台和 DOM 端口，`mini/` 是迷你窗及其主窗侧宿主。
- 新功能放 `features/<功能>/`，state、控制器、投影和组件相邻；跨功能共用放 `shared/`。不用路径别名。

## 启动与同步边界

- `app.ts` 的第一个静态导入是 `app/root-mount.ts`：应用平台样式和侧栏宽度，创建唯一 store，**立即安装根订阅**，用 `render(h(App, props), host)` 完成首屏，之后其他控制器才求值。业务订阅不能抢在根订阅前面，否则嵌套提交后外层旧快照会成为最后一帧。
- 每次提交同步走根投影，不用 nextTick、watch 或 RAF 合批。RAF 只用于动画、焦点阶段、主题同步和音量过渡。
- 根渲染按引用缓存列表、播放控件、页面和浮层模型。播放进度不触及列表，高亮只改新旧两行，收藏只改对应行。
- 同步初始化完成后只发一次 ready，不等异步业务。`audio` 唯一，放在 `#app` 外。
- 本地存储受限时，偏好读取返回默认值，启动照常完成。

## 各层职责

| 层 | 负责 | 不做 |
| --- | --- | --- |
| store 和各 `*-state.ts` | 不可变提交、只读快照、领域 actions | 不碰 DOM、IPC、平台时钟 |
| 根投影（`app/root-*.ts`、`shell-projection.ts`） | 把快照变成稳定的显示模型和回调 | 不另建业务状态 |
| 组件 | 用 props 和回调显示内容，独占写入自己的节点 | 不访问 store、actions、invoke、window |
| 控制器（`home.ts`、`search.ts`、`library-ui.ts`、`appearance.ts` 等） | 事件、请求和版本、焦点、测量、滚动、媒体副作用 | 不写界面内容 |
| 适配器（`media-adapter`、`settings-adapter`、`runtime-api`） | 媒体、偏好和 IPC 边界。`audio` 只从这里写 | |

输入草稿是非受控的：组件只在显式版本变化时写入值，普通提交不覆盖草稿。API Key 不进入模型、快照或 props，只由控制器临时读取和清空。

## 浮层及原生部分

- 浮层外壳常驻，内容由 modal 或 session 决定。关闭保留内容，重新打开才替换。异步回调按会话版本更新，旧请求不能关闭、替换新弹窗或写入报错。
- 资料库读取失败时保留上次成功的列表；重读期间已更新的集合不被旧结果覆盖。新建歌单后，只认本次请求前没有、且名称一致的歌单，认不出就提示失败，不继续加歌。
- 确认播放分 P 时，原行已不在列表中就提示重新选择，不沿用旧下标。分 P 列表整批替换。根在 patch 前记下焦点是否在旧行上，patch 后同步移到关闭按钮。
- 设置、沉浸页和歌词隐藏时继续投影，打开和关闭的阶段由控制器掌握，没有用 Vue Transition。
- `app/shell-stages.ts` 只存动画阶段、侧栏几何和最大化状态，通过 `presentation-refresh.ts` 请求同步投影，不是第二个业务 store。
- 操作菜单统一用 `DsMenu`（Reka UI）：按钮触发以按钮为锚点，右键以指针为锚点。状态里只存是否打开，不存坐标。
- `<html data-window-hidden>` 来自主窗最小化和迷你窗开关。WebView2 在这两种情况下 `document.hidden` 仍为 false，持续动画和逐帧任务要看这个标志。
- 背景图由命令返回 data URL，`settings-adapter.ts` 转成 Blob 地址，先解码再替换，随后释放旧地址。动态背景和封面取色见[动态背景](ui-spec.md#动态背景)。

### 长列表

- 列表所在视图隐藏时高度为 0，`virtual-window.ts` 保留原有范围，不得退回整表渲染。换列表时也要释放从未挂载过的旧行会话。滚动期间只用缓存的行高计算，不写滚动位置；滚动区或上方页头变化时重新测量。
- 分 P 缓存按批一次写入，只更新对应的行；隐藏的列表错过多批后，恢复时按最新快照重新投影。

### 原生端口与例外

主窗节点通过 [`main-window-refs.ts`](../ui/platform/main-window-refs.ts) 回传，只供事件、测量和焦点使用，每个端口都要有这类理由。控制器允许保留的原生写入只有这些：

- `audio` 和 MediaSession；
- `html`、`body` 上的 dataset、属性和 CSS 变量（平台、主题、强调色、背景、侧栏宽度、最大化）；
- 系统窗口的拖动和缩放、指针捕获；
- 焦点、几何读取、滚动位置和 observer；
- 没有挂到页面上的 Image 和 canvas。

`scripts/vue/native-writes.ts` 用 TypeScript 符号识别 DOM 和 CSS 写入，例外按文件加完整表达式登记，失效的登记也会报错。

## 安卓播放

声音在播放服务里，页面上的 `#audio` 从不加载。`platform/remote-audio.ts` 把这个元素的 `currentTime`、`paused`、`play()` 等换成播放服务的状态，照常派发 `timeupdate`、`play`、`pause`，所以进度条、歌词和 `media-adapter` 不分平台。不派发 `ended` 和 `error`：切歌和出错由播放服务处理。

- `features/playback/remote-playback.ts` 的 `remote(指令)` 在安卓上发给播放服务并返回 true，电脑上返回 false、照常往下走。`playback-core.ts` 的每个播放入口开头都先问它。
- 服务推送的 `queueRevision` 变化时读取完整快照，读取期间又收到版本不符的推送就补读。同版本只应用不早于最近推送的快照状态，不重复发换歌通知。推送本身不按时间过滤，系统校时可能让时间倒退。
- 改队列的指令无论成功或失败，都先等正在读取的快照，队列内容仍与操作前相同才再读一次。只有依赖队列的指令等回读完成。队列变了才换算排队中的行号，插播位置按前后队列的首个差异确定。发送前核对条目标识，取快照失败就作废旧行号。粘贴 BV 号轮到执行时再查当前队列。拖动进度时记下音源，发送前已换源就取消。媒体时长还未知时，在音源切换事件后恢复服务进度和曲目时长。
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
| `shared/sheet.ts` | 底部抽屉：`v-sheet` 处理下拉收起和立即卸载时的退场。退场用一份带 `.is-leaving` 的副本，id 与原件相同：进场动画的选择器要排除它，按 id 找浮层用 `liveElement`；遮罩在手指松开时就关，不等 `click`，单独放置的遮罩用 `v-scrim`，弹窗要改变点遮罩的行为传 `onScrim`；刚关上的 300 毫秒内不让连点落到底下的页面 |
| `shared/row-gestures.ts` | 列表左滑和把手排序；排序松手后走列表原有的拖放流程 |
| `features/immersive/player-sheet.ts` | 播放页展开进度，横竖版共用，播放条和播放页推的是同一个值 |
| `features/playback/neighbors.ts` | 只读队列，给出说得准的相邻歌曲 |

触屏翻页和播放页的几何在手势开始和布局改变时测量。跟手时直接写 `transform` 和 `opacity`，松手或点击时把这两种属性交给浏览器插值。中途反向时按同一组关键帧接手，只有当前动画的结束回调可以收尾。电脑窄窗和桌面侧栏仍走原来的实时弹簧。

`npm run preview:mobile` 用合成数据打开手机和平板预览，默认按触屏系统显示，也可以换成电脑窄窗口，代码在 `scripts/preview/`，不进构建产物。新增命令时，预览里没有准备的命令会报「预览里用不了这个功能」，需要时在 `mock.ts` 里补一条。

## 迷你窗

- `mini/window-controller.ts` 先渲染首帧，再读取测量和焦点端口，之后才发就绪。收到 `mini-player-state` 和本地展开都同步 render。
- 组件独占标题、封面、按钮和提示；文档根上的变量由窗口控制器写入。原生拖动、测量、IPC 和存储不进组件。
- `window.localStorage` 在读写时才访问，即使不可用也能按默认值完成握手。
- `vite.config.ts` 构建主入口，`scripts/vite/mini-bundle.ts` 单独构建迷你窗。两份产物各自内联 Vue，不共享 chunk。

## 测试结构与守卫

- `tests/*.test.ts` 在安装依赖前就能跑，只能导入 Node 内置和本地模块。`tests/dom/*.dom.ts` 需要依赖，用 Vite 编译真实界面后在 jsdom 里执行。两类都按文件名自动发现，不用登记。
- 界面构建由 `scripts/vue/application-bundle.ts` 统一处理：一轮测试里同一种构建只做一次，每个用例从头执行一遍代码，模块状态互不影响。夹具里会改变构建结果的开关必须写进 `variant`，否则不同构建会共用一份结果。
- 挂载或重新渲染之后，用 `tests/dom/event-turn.ts` 等一轮再派发事件：Vue 会忽略和监听器同一毫秒的合成事件。
- 类型检查覆盖 `ui/`、`scripts/` 和 `tests/` 的全部文件，零诊断。`tsconfig.node.json` 的 `exclude` 是还没改好的旧测试，只减不增。

| 守住什么 | 在哪里 |
| --- | --- |
| 组件不直接访问 store 和平台、不引入运行时编译 | `scripts/vue/check.ts`、`scripts/vite/javascript-guard.ts` |
| 命令契约、DOM id、ESM 源文件 | command-contract、`scripts/typecheck/dom-assertions.ts`、typescript-source-extensions |
| state 模块纯净、写入归属 | state-architecture 和各领域 architecture 测试 |
| 同步渲染、最先订阅、节点身份 | root-shell.dom、playback-tree.dom、tracks-vue.dom |
| 产物和开发页面一致、启动顺序 | `npm run verify:dist`、real-module-startup.dom |
| Key 和隐私 | settings-privacy.dom、Rust 备份与日志测试 |

**启动监听基线（G0）** 记在 [playback-startup-installation.json](../tests/fixtures/playback-startup-installation.json)，是启动时安装监听的完整顺序。它变化时，先核对播放、请求、`trackchange`、媒体监听、跨窗同步，以及 `taskbar-media-control`、`global-shortcut`、`mini-player-ready`、`mini-player-command` 是否照旧。照旧就更新基线，并在说明里写明条数和首个 `trackchange` 的索引；有变化要先和维护者确认。
