# dsh-keyword-searcher

给 DeepSeek Harness（DSH）用的**会话全文搜索**插件：左侧栏一个搜索面板 + 会话页内一个 `⌘F` 查找条，全部本地匹配，不调模型、不花 token。

- 跨所有 workspace / 会话检索历史消息，点结果打开会话并跳到命中处。
- 每场会话可以展开逐条命中（第几处、用户还是 AI 说的、时间、片段）。
- 会话页 `⌘F` 就地查找，覆盖**整段对话**（历史没加载进 DOM 也能翻回来定位）。
- 「含子会话 / 含归档」默认关闭，需要时勾上。
- 整词没命中时自动退回前缀匹配（`symbo` → `symbol`）。

## 前置条件

1. DSH `0.2.2-rc.5` 左右（插件用到的 `ctx.sessions.search`、`sessionQuery` 索引、`shell.overlay` 插槽）。
2. **全局 session-query 索引必须是打开的**。DSH 默认把 `session-query-sqlite` 的 `openAt` 配成 `never`（只有标题搜索），需要在 profile 的 `cordis.patch.yml` 里覆盖：

   ```yaml
   - id: session-query-sqlite
     config:
       path: /Users/<you>/.dsh/session-query.sqlite
       openAt: first-search
   ```

   注意 patch 会替换整段 `config`，`path` 必须一起写。改完重启一次 DSH，索引会在第一次搜索时建好（本机 140k 文档约 300MB，重建几分钟）。

## 安装

```bash
dsh plugin --profile <profile> add dsh-keyword-searcher
```

或直接从仓库装（等价，跳过 npm）：

```bash
dsh plugin --profile <profile> add github:chibslee/dsh-session-search
```

本地开发用链接方式：

```bash
dsh plugin --profile <profile> add /absolute/path/to/dsh-session-search
```

> **装不上时**：如果报 `ERR_PNPM_TARBALL_EXTRACT … dsh-keyword-searcher-0.0.0-stage.tgz`，是淘宝镜像（`registry.npmmirror.com`）缓存了首次发布时的 `0.0.0-stage` 占位文档。换源装：
>
> ```bash
> dsh plugin --profile <profile> add dsh-keyword-searcher --registry=https://registry.npmjs.org
> ```
>
> 或等镜像同步完再试。

装完重启一次 DSH（host 侧路由要跟着起），之后左侧栏出现「会话全文搜索」入口。

## 用法

| 操作 | 位置 |
| --- | --- |
| 打开搜索面板 | 侧栏「会话全文搜索」，或任意页面按 `⌘⇧F` / `Ctrl+Shift+F` |
| 返回 | `Esc`，或左上角「返回对话」 |
| 会话内查找 | 会话页按 `⌘F` / `Ctrl+F`，或标题右侧放大镜 |
| 上/下一条 | 查找条里 `Enter` / `Shift+Enter`，或 ↑ ↓ |

搜索语法（FTS5，`unicode61` 分词）：

- **整词匹配**：`symbol` 命中 symbol 及包含它的词；`symbo` 先整词试，无结果自动按前缀（→ symbol、symbolic）。
- **前缀只从词首算**：`mbol` 搜不到 `symbol`。
- **空格分词、AND 组合**：`缓存 清理` 要求两个词都出现。
- **中文按连续字串**，英文不区分大小写；标点、引号按普通字符处理。

### 定位行为（0.1.3 起，Enter 见 0.1.4）

- **先看目标在不在当前已加载的那一页**：命中段落的上下文对得上就直接滚过去；对不上才 `loadThrough(seq)` 把历史拉回来。判断顺序反了会跳过翻页，表现就是按上下箭头完全没反应。
- 翻页期间计数显示 `…`（`aria-busy`），落位靠"等目标消息真的挂进 DOM"而不是固定 sleep，超时上限 2.5s；任何出口（含被新一次跳转顶掉、翻页抛错）都会把 `…` 复位。
- 落位期间的按键**排队**，不丢弃：一次跳转还在滚的时候又按了几下，落定后按顺序补跳（队列上限 20）。0.1.3 之前是"新跳转顶掉旧的"，表现就是按住 `Enter` 一次都不动。
- 滚动目标是"真能滚的那个元素"：先看 `[data-conversation-scroll]`，它自身不可滚（可能是外壳）就从目标往上找第一个可滚祖先，都找不到才退回 `scrollIntoView`。不做这一步会出现"代码跑了但页面纹丝不动"。
- 远距离落位瞬时到位、近距离才用平滑动画；历史前插导致视口被顶走时做一次有界校正（>60px 才纠）。
- 计数分母是**可跳转条数**（索引命中列表长度），不是 DOM 里当前渲染的命中数；鼠标悬停显示索引里的总数，被 `perSession` 截断时显示 `全对话 N 处，可跳 M 处`。

### `Enter` 和「下一个」为什么曾经不一致（0.1.4 修）

两条路径调的本来就是同一个 `step(dir)`，问题全在时序：

1. **按键连发**：按住 `Enter` 时 keydown 反复触发，每次跳转都会把上一次作废，结果一次都没落位。按钮是离散点击，所以看不出这毛病。
2. **索引还没回来**：敲完词立刻按 `Enter`，索引 effect 还在 220ms 去抖 + 一次 HTTP 里，`wholeHitsRef` 还是上一个关键词的列表 —— 会拿旧 `seq` 跳到无关位置。现在换词瞬间就清空旧列表，并且先判断"这个关键词的索引算过了没"，没算过就先排队。
3. **IME 组字**：中文输入法按 `Enter` 是提交候选词，不该触发跳转。已判 `e.isComposing || e.keyCode === 229`。
4. **焦点被抢**：点完按钮输入框失焦，后续输入丢失。按钮加了 `onMouseDown: preventDefault`。

按 `Enter` / `Shift+Enter` 或 ↑ ↓，行为与按钮完全一致。

### 回搜索页不重新检索（0.1.5）

搜索面板是 `main` 插槽里的一个组件，点进某个会话时会被卸载，组件内的查询词和结果随之丢失；回来只能重敲一遍、再走一次网关检索 + 逐条命中路由，很慢。

现在用模块级短时缓存（`searchCache`，TTL 5 分钟，最多 8 条，键 = 关键词 + `perSession` / 含工具输出 / 含子会话 / 含归档 四项开关）：

- 点进会话再回搜索页：输入框和结果直接还原，0 次网络请求；等过 200ms 去抖也不会重新搜索。
- 在搜索页里换回一个刚才搜过的词：同样命中缓存，即时出结果。
- 改任一开关（每会话条数 / 含工具输出 / 含子会话 / 含归档）→ 缓存键不同，重新检索，不会误用旧结果。
- 清空输入框会清掉"上次查询"，再回来是空白的搜索页（不会自动塞回旧词）。
- 超过 TTL：还原查询词但不显示旧结果，自动重新检索一次。

## 实现

- `client.js`：手写的 module-loader 产物（`window.__ModuleLoader__.load({...})`），注册四个插槽 —— `main`（面板）、`sidebar.panellist`（入口）、`conversation.session.header.utilities`（放大镜）、`shell.overlay`（查找条与高亮层）。
- `index.js`：host 侧，注册两条同源只读路由：
  - `GET /ssv-search/events?q=&ids=&perSession=&tools=` —— 直接读 `~/.dsh/session-query.sqlite` 的 FTS5 表（`persisted_docs`），一条 `MATCH` 几毫秒；官方 `searchEvents` 每次调用都全量重观测索引，逐会话调用会慢到秒级。
  - `GET /ssv-search/state` —— 返回 subagent / 归档会话名单，供面板过滤。
- 高亮用 overlay 色块（`Range.getClientRects()` + 绝对定位），不用 CSS Custom Highlight API —— 后者在 Electron 里会静默失效。

## 已知限制

- 依赖 `session-query-sqlite` 的索引 schema（`persisted_docs` 虚表），DSH 升级后可能需要跟着改。
- 思维链（reasoning）不在索引里，只能搜正文与工具输出。
- 路由不校验鉴权，只监听 loopback 同源；如果你把 DSH 暴露到公网，请自行加一层。
- 单场会话最多取 1000 条命中作跳转目标（host 侧 `LIMITS.perSession`，调大需重启 App；只刷新页面时仍按旧上限截断，悬停提示会说明）。

## License

MIT
