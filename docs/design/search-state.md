# 搜索状态

应用数据目录的 `search_state.json` 使用 version 1 和共用存储锁，按既有方式原子写入。启动时读取一次。文件缺失、解析失败或版本不符时按空缓存处理。文件只存搜索词、时间、列表元数据和分页游标。

`history` 保存最近 10 个成功的非空第一页搜索词。比较前去掉首尾空白并转小写，重复词移到最前，展示使用最近一次输入的大小写。删除或清空历史会保留缓存结果。

`lastResult` 保存关键词、分区、类型、保存时间、结果和分页游标。最新有效的第一页成功后替换，后续同条件的连续页追加已经在前端去重的条目。达到 100 条后停止写入追加项。最后一页只存下部分条目时，保留上一完整页的游标，重启后重新获取该页并去重，补齐未存下的条目。失败、风控和过期请求均无写入。

旧的 localStorage 关键词保留为无结果缓存时的启动草稿。既有 AI 搜索历史和备份继续使用 `search-history.json`，只在显式搜索成功后记录。设置里的清空操作清除这两套历史，搜索框菜单管理本地的最近 10 条。

## 受限提示、翻页重试与冷却

`search_videos` 失败字符串统一为 `SEARCH_TEMPORARILY_RESTRICTED:<N>`，`N` 是后端向上取整的剩余秒数；旧格式裸串按首轮 60 秒兜底。`search-state.ts` 解析后写入 `cooldownRemaining`，并把 `view.status` 与可见的 `view.alert` 都设为 `B 站暂时限制了搜索，请约 <N> 秒后再试`。非受限失败界面只显示 `搜索失败，请稍后重试`、`加载更多失败，请稍后重试`，原始报错仅经 `adapter.report("warn", ...)` 写日志。首页 `get_recommendations` 返回同一错误码时，`app-state.ts` 把它转换成同一中文提示，不再把英文错误放进 setupSub。

翻页失败写入 `loadMoreFailed`，滚动自动加载与 action 自身都会停止；列表底部按钮 `#search-retry-button` 用 `v-if` 仅在失败后渲染，普通态文案为 `加载失败，点击重试`，`cooldownRemaining > 0` 时禁用并显示 `加载失败，请约 <N> 秒后重试`。点击按钮调用 `retryLoadMoreSearchResults`，以 `{ retry: true }` 放行一次分页；新搜索、切分区/排序、BV 重置也清除该标记。

倒计时不在 store：控制器 `features/search/search.ts` 在订阅到 `cooldownRemaining > 0` 时启动 1 秒 `setInterval` 调用 `tickCooldown`，归零后立即 `clearInterval`；冷启动不创建计时器。侧栏在当前搜索页再次点击时，冷却期内只调用 `showRestrictionNotice` 更新提示，不发 `search_videos`。任意搜索或翻页成功后清零前端冷却，与后端成功复位一致。
