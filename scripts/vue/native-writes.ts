import assert from "node:assert/strict";
import path from "node:path";
import ts from "typescript";

type NativeWrite={file:string;line:number;expression:string};
function collectNativeWrites(root:string):NativeWrite[] {
  const config=ts.readConfigFile(path.join(root,"scripts/typecheck/tsconfig.main.json"),ts.sys.readFile);
  const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,path.join(root,"scripts/typecheck"));
  const program=ts.createProgram([...new Set([...parsed.fileNames,...ts.sys.readDirectory(path.join(root,"ui"),[".ts"])])],parsed.options),checker=program.getTypeChecker(),writes:NativeWrite[]=[];
  const domDeclaration=(symbol:ts.Symbol|undefined)=>symbol?.declarations?.some(declaration=>/\/lib\.dom\.d\.ts$/.test(declaration.getSourceFile().fileName.replaceAll("\\","/"))) ?? false;
  function nativeType(type:ts.Type):boolean {
    if(type.isUnion())return type.types.some(nativeType);
    const symbol=type.getSymbol();
    if(domDeclaration(symbol) && ["Node","Element","CSSStyleDeclaration","DOMStringMap","DOMTokenList"].includes(symbol!.name))return true;
    return Boolean(type.flags & ts.TypeFlags.Object) && Boolean((type as ts.ObjectType).objectFlags & (ts.ObjectFlags.Class|ts.ObjectFlags.Interface)) && (checker.getBaseTypes(type as ts.InterfaceType)??[]).some(nativeType);
  }
  function domMember(node:ts.Expression):boolean {
    if(!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node))return false;
    const receiver=checker.getNonNullableType(checker.getTypeAtLocation(node.expression));
    return nativeType(receiver);
  }
  for(const source of program.getSourceFiles()) {
    const file=path.relative(root,source.fileName).replaceAll("\\","/");
    if(!file.startsWith("ui/") || file.includes("/components/") || source.isDeclarationFile || ["ui/app/root-mount.ts","ui/mini/root-mount.ts"].includes(file))continue;
    function visit(node:ts.Node):void {
      let target:ts.Expression|undefined;
      if(ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)target=node.left;
      if((ts.isPrefixUnaryExpression(node)||ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(node.operator))target=node.operand;
      if(ts.isDeleteExpression(node))target=node.expression;
      if(ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ["setAttribute","removeAttribute","toggleAttribute","append","appendChild","prepend","replaceChildren","replaceChild","removeChild","insertBefore","insertAdjacentHTML","insertAdjacentElement","insertAdjacentText","before","after","replaceWith","setAttributeNS","removeAttributeNS","remove","add","toggle","replace","setProperty","removeProperty"].includes(node.expression.name.text))target=node.expression;
      if(ts.isCallExpression(node) && ["Object.assign","Object.defineProperty","Reflect.set","Reflect.deleteProperty"].includes(node.expression.getText(source)) && node.arguments[0] && nativeType(checker.getNonNullableType(checker.getTypeAtLocation(node.arguments[0]))))writes.push({file,line:source.getLineAndCharacterOfPosition(node.getStart()).line+1,expression:node.getText(source).replace(/\s+/g," ")});
      if(target && !(ts.isPropertyAccessExpression(target) && /^on[a-z]/.test(target.name.text)) && domMember(target))writes.push({file,line:source.getLineAndCharacterOfPosition(node.getStart()).line+1,expression:node.getText(source).replace(/\s+/g," ")});
      ts.forEachChild(node,visit);
    }
    visit(source);
  }
  return writes;
}
const allowedWrites:Readonly<Record<string,string>>={
  "ui/app/mobile-nav.ts:copy.inert = true": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:copyHost()?.append(under.copy)": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:copyHost()?.replaceChildren()": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:host.append(old.copy)": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:input.value = typed[index].value": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:old.copy.classList.add(\"is-top\")": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:old.copy.style.removeProperty(property)": "手机翻页：旧页面的静态副本，不在 Vue 树里",
  "ui/app/mobile-nav.ts:page.scrollTop = 0": "手机推入新页面从顶部开始",
  "ui/app/mobile-nav.ts:body.scrollTop = 0": "平板横屏换一个设置分类，右边从顶部开始",
  "ui/app/page-anchor.ts:scroller.scrollTop += top - lineOf(page)": "换版式后把读到的地方放回原来的高度",
  "ui/app/page-anchor.ts:page.scrollTop = page.scrollHeight - page.clientHeight": "长列表已到底，转屏后贴住新的底部",
  "ui/platform/text-scale.ts:probe.textContent = \"字\"": "量系统字号用的临时节点，量完就移除",
  "ui/platform/text-scale.ts:Object.assign(probe.style, { position: \"fixed\", visibility: \"hidden\", fontSize: \"100px\", lineHeight: \"1\" })": "量系统字号用的临时节点，量完就移除",
  "ui/platform/text-scale.ts:document.body.append(probe)": "量系统字号用的临时节点，量完就移除",
  "ui/platform/text-scale.ts:probe.remove()": "量系统字号用的临时节点，量完就移除",
  "ui/app/startup-platform.ts:document.documentElement.dataset.touch = \"\"": "根节点标记触屏系统，挂载前写一次",
  "ui/platform/touch-styles.ts:link.media = media": "触屏系统启动时打开平板和触屏的样式表，电脑上不执行",
  "ui/platform/text-scale.ts:document.documentElement.style.setProperty(\"--text-scale\", scale.toFixed(2))": "根节点上的系统字号倍数",
  "ui/app/mobile-nav.ts:page?.style.removeProperty(property)": "手机翻页跟手位移，停稳后移除；Vue 不绑定这些行内样式",
  "ui/app/mobile-nav.ts:pageMotion.bar.style.opacity = String(Math.max(0, value) ** 3)": "返回栏跟着翻页淡入淡出，停稳后移除；Vue 不绑定这个行内样式",
  "ui/app/mobile-nav.ts:pageMotion.top.style.transform = `translateX(${((1 - value) * 100).toFixed(3)}%)`": "手机翻页跟手位移，停稳后移除；Vue 不绑定这些行内样式",
  "ui/app/mobile-nav.ts:pageMotion.under.style.clipPath = `inset(0 ${(covered * (1 - PARALLAX) * 100).toFixed(3)}% 0 0)`": "手机翻页跟手位移，停稳后移除；Vue 不绑定这些行内样式",
  "ui/app/mobile-nav.ts:pageMotion.under.style.opacity = String(1 - covered * .4)": "手机翻页跟手位移，停稳后移除；Vue 不绑定这些行内样式",
  "ui/app/mobile-nav.ts:pageMotion.under.style.transform = `translateX(${(-covered * PARALLAX * 100).toFixed(3)}%)`": "手机翻页跟手位移，停稳后移除；Vue 不绑定这些行内样式",
  "ui/shared/row-gestures.ts:actions.style.width = `${Math.max(0, value * width - 8).toFixed(1)}px`": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:actions.toggleAttribute(\"data-armed\", armed)": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:item.style.removeProperty(\"transform\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:item.style.transform = `translateY(${offset.toFixed(1)}px)`": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:item.style.transform = shift ? `translateY(${shift}px)` : \"\"": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:row.removeAttribute(\"data-sorting\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:row.removeAttribute(\"data-swiped\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:row.setAttribute(\"data-sorting\", \"\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:row.setAttribute(\"data-swiped\", \"\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:row.style.transform = value ? `translateX(${(-value * width).toFixed(1)}px)` : \"\"": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/row-gestures.ts:scroller.scrollTop += push": "列表排序拖到边缘时自动滚动",
  "ui/shared/row-gestures.ts:swipe.row.removeAttribute(\"data-swiped\")": "手机列表左滑和排序的跟手位移与标记，结束后移除；Vue 不绑定这些属性",
  "ui/shared/sheet.ts:copy.classList.add(\"is-leaving\")": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:copy.inert = true": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:copy.remove()": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:copy.style.setProperty(\"--from\", `${new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42}px`)": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:element.parentElement?.append(copy)": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:node.scrollTop = scrollers[index]": "浮层退场用的静态副本，不在 Vue 树里",
  "ui/shared/sheet.ts:panel.dataset.sheet = \"\"": "手机抽屉的跟手位移与标记；Vue 不绑定这些属性",
  "ui/shared/sheet.ts:panel.style.removeProperty(\"transform\")": "手机抽屉的跟手位移与标记；Vue 不绑定这些属性",
  "ui/shared/sheet.ts:panel.style.removeProperty(\"transition\")": "手机抽屉的跟手位移与标记；Vue 不绑定这些属性",
  "ui/shared/sheet.ts:panel.style.transform = `translateY(${Math.max(0, from + delta).toFixed(1)}px)`": "手机抽屉的跟手位移与标记；Vue 不绑定这些属性",
  "ui/shared/sheet.ts:panel.style.transition = \"none\"": "手机抽屉的跟手位移与标记；Vue 不绑定这些属性",
  'ui/app/main.ts:document.documentElement.toggleAttribute("data-pointer-focus", pointer)': "文档根焦点样式标记，不触发 Vue 渲染",
  "ui/features/settings/dynamic-background.ts:root.dataset.imageScheme = scheme": "documentElement 整窗图片方案；仅写变化值，不写 Vue 宿主",
  "ui/features/settings/dynamic-background.ts:root.dataset.imageMode = mode": "documentElement 低档适配/高档统一前景模式；仅写变化值",
  'ui/features/settings/dynamic-background.ts:document.documentElement.style.setProperty("--touch-wallpaper", wallpaper)': "触屏窗口的离屏壁纸，正文和吸顶栏共用",
  'ui/features/settings/dynamic-background.ts:document.documentElement.style.setProperty("--wall-tone-light", toneColor(average, "light"))': "主窗口根节点背景图代表色令牌",
  'ui/features/settings/dynamic-background.ts:document.documentElement.style.setProperty("--wall-tone-dark", toneColor(average, "dark"))': "主窗口根节点背景图代表色令牌",
  'ui/features/playback/cover-colors.ts:document.documentElement.style.setProperty(name, colors?.vars[name] ?? "")': "主窗口根节点封面代表色令牌",
  'ui/features/playback/cover-colors.ts:image.crossOrigin = "anonymous"': "离屏封面取色，不进入应用树",
  'ui/features/playback/cover-colors.ts:image.referrerPolicy = "no-referrer"': "离屏封面取色，不进入应用树",
  "ui/features/playback/cover-colors.ts:image.src = url": "离屏封面取色，不进入应用树",
  "ui/features/playback/cover-colors.ts:canvas.width = width": "离屏拼延伸底图，不进入应用树",
  "ui/features/playback/cover-colors.ts:canvas.height = height": "离屏拼延伸底图，不进入应用树",
  "ui/features/playback/cover-colors.ts:canvas.width = GRID_WIDTH": "离屏封面取色，不进入应用树",
  "ui/features/playback/cover-colors.ts:canvas.height = GRID_HEIGHT": "离屏封面取色，不进入应用树",
  "ui/features/playback/cover-colors.ts:output.width = width": "离屏绘制色场和延伸底图，不进入应用树",
  "ui/features/playback/cover-colors.ts:output.height = height": "离屏绘制色场和延伸底图，不进入应用树",
  "ui/features/settings/dynamic-background.ts:canvas.width = 96": "离屏背景图采样；不写 Vue 宿主",
  "ui/features/settings/dynamic-background.ts:canvas.height = Math.max(1, Math.round(96 * height / width))": "离屏背景图按窗口比例采样",
  "ui/features/settings/dynamic-background.ts:decoded.src = next": "复用背景加载投影，只解码 data URL；不新增监听",
  'ui/app/track-columns.ts:document.documentElement.style.setProperty(`--track-${column}-width`, `${widths[column]}px`)': "文档根四项固定列偏好；有效列宽由 CSS 收缩，不写 Vue 宿主节点",
  "ui/features/settings/dynamic-background.ts:loadingImage.src = \"\"": "离屏 Image/canvas 采样，不进入应用树",
  "ui/features/settings/dynamic-background.ts:image.crossOrigin = \"anonymous\"": "离屏 Image/canvas 采样，不进入应用树",
  "ui/features/settings/dynamic-background.ts:image.referrerPolicy = \"no-referrer\"": "离屏 Image/canvas 采样，不进入应用树",
  "ui/features/settings/dynamic-background.ts:image.decoding = \"async\"": "离屏 Image/canvas 采样，不进入应用树",
  "ui/features/settings/dynamic-background.ts:canvas.width = width": "离屏 Image/canvas 按原比例采样；不写 Vue 宿主，宿主节点写入一律由组件负责",
  "ui/features/settings/dynamic-background.ts:canvas.height = height": "离屏 Image/canvas 按原比例采样；不写 Vue 宿主，宿主节点写入一律由组件负责",
  "ui/features/settings/dynamic-background.ts:generatedArtwork.src = dataUrl": "只预解码离屏生成的封面位图；主题提交前可直接绘制",
  "ui/features/settings/dynamic-background.ts:image.src = url": "离屏 Image/canvas 采样，不进入应用树",
  "ui/app/sidebar.ts:root.style.setProperty(\"--sidebar-width\", `${width}px`)": "documentElement 平台、主题与启动属性",
  "ui/app/sidebar.ts:root.dataset.sidebarCollapsed = String(state.collapsed)": "documentElement 平台、主题与启动属性",
  "ui/app/sidebar.ts:delete root.dataset.sidebarDragging": "documentElement 平台、主题与启动属性",
  "ui/app/sidebar.ts:root.dataset.sidebarDragging = \"true\"": "documentElement 平台、主题与启动属性",
  "ui/app/startup-platform.ts:document.documentElement.dataset.platform = /Android/i.test(navigator.userAgent) ? \"android\" : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? \"macos\" : \"windows\"": "documentElement 平台、主题与启动属性",
  "ui/app/startup-platform.ts:document.documentElement.dataset.startupFailed = \"true\"": "documentElement 平台、主题与启动属性",
  "ui/app/window-controls.ts:document.documentElement.dataset.windowHidden = String(hidden)": "documentElement 平台、主题与启动属性",
  "ui/app/window-controls.ts:document.documentElement.dataset.windowMaximized = String(isMaximized)": "documentElement 平台、主题与启动属性",
  'ui/features/settings/appearance.ts:root.classList.add("theme-switching")': "documentElement 交互式主题提交开始，临时抑制过渡",
  'ui/features/settings/appearance.ts:root.classList.remove("theme-switching")': "documentElement 交互式主题提交后的短暂过渡抑制结束",
  "ui/features/settings/settings-view.ts:dom.root.dataset.theme=state.theme??\"dark\"": "documentElement 平台、主题与启动属性",
  "ui/features/settings/settings-view.ts:dom.root.style.removeProperty(property)": "documentElement 平台、主题与启动属性",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--glass-blur\",state.glassBlur+\"px\")": "documentElement 平台、主题与启动属性",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--background-dim\",String(state.backgroundDim/100))": "documentElement 平台、主题与启动属性",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--ds-accent\", accent)": "主窗口根节点强调色令牌",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--ds-ink\", scheme === \"light\" ? ink : \"\")": "主窗口根节点强调色令牌",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--ds-ink-light\", accentValues(state.accentColor, \"light\").ink)": "主窗口背景图子区域浅色墨色令牌",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--accent-\" + [\"r\", \"g\", \"b\"][index], String(channel))": "主窗口根节点兼容强调色通道",
  "ui/features/settings/settings-view.ts:dom.root.style.setProperty(\"--app-background\",'url(\"'+state.background.dataUrl+'\")')": "documentElement 平台、主题与启动属性",
  "ui/features/settings/settings-view.ts:dom.root.style.removeProperty(\"--app-background\")": "documentElement 平台、主题与启动属性",
  "ui/features/playback/playback-core.ts:audio.removeAttribute(\"src\")": "Vue 宿主外唯一 audio",
  "ui/features/playback/playback-core.ts:audio.src = info.audioUrl": "Vue 宿主外唯一 audio",
  "ui/features/danmaku/danmaku-painter.ts:image.width = image.height = 0": "离屏画好的弹幕文字，不进入应用树",
  "ui/features/danmaku/danmaku-painter.ts:image.height = 0": "离屏画好的弹幕文字，不进入应用树",
  "ui/features/danmaku/danmaku-painter.ts:image.width = Math.ceil(made.width * ratio)": "离屏画好的弹幕文字，不进入应用树",
  "ui/features/danmaku/danmaku-painter.ts:image.height = Math.ceil(size * 1.7 * ratio)": "离屏画好的弹幕文字，不进入应用树",
  "ui/features/danmaku/danmaku-painter.ts:canvas.width = pixelWidth": "弹幕画布的像素大小，画布由组件挂载，Vue 不绑定这些属性",
  "ui/features/danmaku/danmaku-painter.ts:canvas.height = pixelHeight": "弹幕画布的像素大小，画布由组件挂载，Vue 不绑定这些属性",
  "ui/features/danmaku/danmaku-painter.ts:canvas.width = canvas.height = 0": "弹幕画布的像素大小，画布由组件挂载，Vue 不绑定这些属性",
  "ui/features/danmaku/danmaku-painter.ts:canvas.height = 0": "弹幕画布的像素大小，画布由组件挂载，Vue 不绑定这些属性",
  "ui/features/video/video-sync.ts:video.muted = true": "静音画面不参与声音播放",
  "ui/features/video/video-sync.ts:video.src = url": "视频同步器独占媒体源，Vue 只挂载节点",
  "ui/features/video/video-sync.ts:video.removeAttribute(\"src\")": "卸载时释放解码器和代理连接",
  "ui/features/video/video-sync.ts:video.currentTime = target": "画面对齐声音时间",
  "ui/features/video/video-sync.ts:video.playbackRate = playbackRate": "跳转时恢复声音倍速",
  "ui/features/video/video-sync.ts:video.playbackRate = rate": "按时间差微调画面倍速",
  "ui/features/playback/playback-core.ts:audio.currentTime = Math.min(Math.max(0, position), maxPosition)": "Vue 宿主外唯一 audio",
  "ui/features/playback/playback-core.ts:audio.currentTime = Math.min( Math.max(0, Number(resumePosition) || 0), Number.isFinite(maxPosition) ? maxPosition : 0, )": "Vue 宿主外唯一 audio",
  "ui/features/immersive/lyrics.ts:linesElement.scrollTop = 0": "歌词几何滚动副作用",
  "ui/features/search/search.ts:searchResults.scrollTop = 0": "再次点击搜索侧栏项时由控制器回顶",
  "ui/app/main-window-ready.ts:startupRoot.dataset.startupComplete = \"true\"": "documentElement 平台、主题与启动属性",
  "ui/mini/window-controller.ts:root.dataset.theme = [\"light\", \"image\", \"dynamic\"].includes(state.theme ?? \"\") ? state.theme ?? \"dark\" : \"dark\"": "documentElement 平台、主题与启动属性",
  "ui/mini/window-controller.ts:root.style.setProperty(\"--ds-accent\", preset?.accent ?? ink)": "迷你窗口根节点强调色令牌",
  "ui/mini/window-controller.ts:root.style.setProperty(\"--ds-ink\", ink)": "迷你窗口根节点强调色令牌",
  "ui/mini/window-controller.ts:root.style.setProperty(\"--accent-\" + name, String(parseInt(ink.slice(index * 2 + 1, index * 2 + 3), 16)))": "迷你窗口根节点兼容强调色通道"
};
function checkNativeWrites(root:string):void {
  const used=new Set<string>();
  for(const write of collectNativeWrites(root)) {
    const key=write.file+":"+write.expression;
    assert.ok(allowedWrites[key],`Native UI write: ${write.file}:${write.line}: ${write.expression}`);
    used.add(key);
  }
  for(const key of Object.keys(allowedWrites))assert.ok(used.has(key),"Stale native-write exception: "+key);
}
export {checkNativeWrites,collectNativeWrites};
if(import.meta.main)checkNativeWrites(path.resolve(import.meta.dirname,"../.."));
