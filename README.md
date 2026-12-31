# 问答模式开关（dsh-qa-switch）

给 DeepSeek Harness（DSH）的每个会话增加一个**可随时切换的只读问答模式**。开关直接放在聊天输入框旁，支持中英文界面，并具备**运行中切换只在下一轮生效**和**问答模式下官方插话改为下一轮排队**的机制。

Adds a bilingual, per-session **Q&A mode switch** beside the DSH composer. While Q&A mode is active, only read-only and network-query tools are allowed, changing tools are blocked before dispatch, and official mid-turn interjections are queued for the next turn instead of interrupting the current one. Toggling while a turn is running applies at the turn boundary, never halfway through the current turn.

## 功能 / Features

- **聊天框按钮**：直接显示在输入框内左侧工具行（`conversation.input.left`，紧邻官方“代理预设”控件，不需要点“+”或在命令菜单中查找），是**纯文字胶囊按钮**，中文文案为「问答模式」、英文为「Q&A Mode」；**无图标、无加号、无徽章、无附加文案**。样式仿 DeepSeek C 端「深度思考 / 智能搜索」开关：关闭时为浅色半透明胶囊 + 半透明细边框 + 次级文字色；开启后变为半透明蓝色填充 + 半透明蓝色边框 + 蓝色文字；悬停时颜色略微加深。全部由 DSH 主题 token 经 `color-mix` 派生，亮/暗色主题自动适配。
- **只靠按钮反馈，不刷聊天记录**：点击按钮切换成功后，命令 handler 返回空的可见文本（`{ kind: 'success', text: '' }`），不会在对话区打印「问答模式已开启 / 已关闭」之类提示；状态反馈完全由按钮颜色与 `aria-pressed` 体现。仅当切换失败时在按钮旁显示红色错误。
- **中英双语**：界面文字跟随 DSH 当前语言（`zh*` 用中文，其余用英文）；插件管理器的标题和描述也有中英文版本。命令结果与拒绝原因同时给出中英文。
- **只读工具守卫**：问答模式激活时，在工具真正执行前拦截一切非只读/网络查询工具，返回明确的中英文拒绝原因。默认拒绝不认识的工具，避免遗漏新加的写入工具。
- **官方插话转为下轮排队**：问答模式激活时，输入框的“插话发送”“插话发送全部排队消息”等官方入口都会把消息送到下一轮队列，不中断当前回复，也不丢失消息。
- **运行中切换只在下一轮生效**：一轮对话进行中点击开关，只记录“待开启 / 待关闭”；当前轮继续使用原来的工具权限、提示词和插话行为，直到本轮结束、下一轮开始（或本轮结束进入空闲）才切换。当前轮中再次点击可取消待切换状态。
- **按会话保存**：状态由 DSH 已有的 `command/run`、`command/done`、`turn/start`、`turn/end` 事件推导，不写入自定义会话事件类型；刷新页面、恢复会话、fork 后仍保留。其他会话不受影响。
- **随时退出**：再次点击按钮，或输入 `/ask off`；空闲时立即恢复写工具和普通插话，运行中则等下一轮恢复。

## 兼容性 / Compatibility

| 项 | 要求 |
| --- | --- |
| DSH | `>=0.2.0-rc.1 <0.4.1-0`（`package.json` 的 `engines.dsh`） |
| Node.js | `>=22.19.0` |
| 平台 | Web / Desktop 的会话输入区（`dsh.client.platform: web`） |

说明：检查时 npm 上没有无后缀的 `0.2.0`、`0.3.0`、`0.4.0`，对应版本线实际发布的是 `0.2.0-rc.1`、`0.2.3-alpha.4`、`0.3.0-rc.5`、`0.4.0-rc.2` 等。本插件声明的范围覆盖这些 0.2.x、0.3.x、0.4.0 预发布和正式版（如果发布），并特意排除了未验证的 `0.4.1+`。实现针对已核对的接口差异做了适配：

- `0.2.0-rc.1`：`sessionProjections.register()` 同步返回 disposer，宿主通过 `ctx.sessionProjections.stateOf(session, key)` 读状态；本插件自动识别并走旧接口。
- 较新的 0.2.x、0.3.x、`0.4.0-rc.2`：`await sessionProjections.register()` 返回带 `stateOf(session)` 的句柄；本插件使用该句柄。
- 各版本均使用相同的现有扩展点：`ctx.tools.guard`、`ctx.systemPrompt.section`、`ctx.commands.register`、`agent/created`、`conversation.input.left`、`ctx.remote.commands.execute`。

完整运行时验证记录见下方“验证 / Verification”。

## 安装 / Installation

本目录本身就是 DSH 组合包（`package.json` 声明了 `dsh.bundle.patch`）。

**桌面端 / Desktop**

1. 打开侧边栏 **插件 / Plugins** → **添加插件 / Add plugin**。
2. 选择本目录，或填入打包后的 `.tgz` 路径 / Git 仓库地址。
3. 确认列表中启用「问答模式开关 / Q&A mode switch」，打开一个会话，输入框左侧工具行应出现「问答模式 / Q&A Mode」按钮。

**CLI（自定义 profile，不适用于保留的 `desktop` profile）**

```powershell
dsh plugin --profile web add link:"D:\path\to\dsh-qa-switch"
# 或安装打包产物
dsh plugin --profile web add "D:\path\to\dsh-qa-switch-1.5.0.tgz"
```

本地 `link:` 方式修改源码后，需要按 DSH 的 HMR 规则重新组合或重启使其生效。打包产物已包含运行时所需的全部文件（`index.js`、`client.js`、locale、icon、patch）；`zod` 会作为普通依赖安装。

## 使用 / Usage

- 点击输入框左侧的「问答模式」进入问答模式；按钮由浅色半透明胶囊变为半透明蓝色胶囊、文字变蓝，表示当前轮已生效，再点一次请求退出。
- 也可输入 `/ask` 进入、`/ask off` 退出。按钮内部调用的是同一条 `/ask` 命令，不维护第二套状态。
- 一轮对话正在运行时点击：
  - 关闭状态下点击 → 按钮变为半透明蓝边虚线胶囊（悬停提示“下一轮生效”），本轮仍可正常改文件/执行/插话；本轮结束或下一次用户消息开启新轮后，问答模式生效。
  - 开启状态下点击 → 按钮变为半透明蓝边虚线胶囊（悬停提示“下一轮关闭”），本轮仍保持只读并禁用插话；本轮结束后恢复普通模式。
  - 待切换期间再次点击 → 取消待切换，保持当前已生效状态。
- 按钮旁出现红色「切换失败 / Failed」及 `!` 时，悬停可看具体 RPC/命令错误；未识别的 `/ask` 命令也会在此提示。
- 界面语言跟随 DSH 设置切换，无需重新加载插件。

### 生效时到底限制什么

**允许（只读与网络查询）**

`read`、`read_range`、`read_image`、`glob`、`grep`、`lsp`、`skill`、`web_search`、`web_fetch`、`ask_user_question`、`tool_catalog`、`cordis_inspect`、`timeline_read`、`timeline_pull`、`job_output`、`job_list`、`schedule_list`、`schedule_view`、`archive_list`、`archive_history`、`github_status`、`github_read`、`github_search`、`github_diff`、`github_accel_resolve`、`github_accel_probe`、`github_accel_read`，以及名称以只读动词开头的查询工具（如 `read_*`、`list_*`、`get_*`、`search_*`、`query_*`、`fetch_*`，包括 `mcp__server__search_docs` 这类命名）。

**禁止（默认拒绝规则）**

- 文件/仓库修改：`write`、`edit`、`apply_patch`、`str_replace_editor`、`present`、`todo_write`、`github_file`、`github_extract`、`github_accel_download`、`github_accel_clone`。
- 执行与终端：`bash`、`pwsh`、`shell`、`terminal_*`、`job_kill`、`cua_run_code`、`computer_use`、`office_convert/recalculate/render`。
- 委派与编排：`subagent`、`subagent_fork`、`send_message`、`workflow`、`team_task_*`、`spawn_teammate`、`cordis_define/run/stop/undefine`。
- 状态/定时/配置修改：`create_goal`、`update_goal`、`schedule_create`、`schedule_edit`、`timeline_tree/tasks/reply`、`archive_sessions`、`archive_restore`、`plugin_manager`、`github_actions`、`github_pr`、`github_issue`、`github_repo`、`github_release`、`github_org`、`github_api` 等可能写入的工具。
- 任何未识别、未归类为只读的工具（包括未显式放行的 MCP 写入或未知工具）。
- 名称以只读动词开头但同时包含写操作词的“混合”工具（如 `get_or_create_*`、`read_and_delete`）。

被拦截的工具仍会出现在工具列表中，以保持模型请求前缀稳定，但调用会在分发前被 `ctx.tools.guard` 拒绝。若某个第三方只读 MCP/查询工具被默认拒绝，可在配置里显式加入 `allowTools`；`denyTools` 优先级最高。

### 官方插话如何被禁用

DSH 中“插话发送”和“排队消息 → 插话发送”最终都调用 Agent 的 `steer`/下一步转向路径。本插件在 Agent 创建时包装实例的 `steer` 与 `send`：

- 问答模式已生效时，下一步转向（`next-step` + `wakeup=true`）改为下一轮排队（`next-turn`），消息不会丢失，也不会进入当前轮的下一步。
- `agent.inject()` 等内部上下文注入（`wakeup=false`）不受影响。
- 其他会话、以及问答模式未生效的轮次，插话保持原行为。
- 一轮进行中切到问答模式时，包装器只看**当前轮已生效的** `active`，所以本轮插话仍照常立即送达；等本轮结束、新轮开始后才改为排队。
- 插件卸载或 HMR 时会恢复 Agent 原有方法；重复安装会先撤掉旧包装，不会叠加。

> 由于 DSH 当前没有单独公开的“禁用插话”扩展点，这一部分是针对 Agent 实例方法的兼容包装。如果某个会话的 Agent 对象不可扩展（无法安装包装），插件会在日志里警告该 Agent 的插话未受保护，但只读工具守卫和提示词仍生效。

## 配置 / Configuration

所有字段可选；默认配置已可用。要覆盖时在 profile 的 `cordis.patch.yml` 里按 id `qa-switch` 配置：

```yaml
- id: qa-switch
  name: '@local/dsh-qa-switch'
  config:
    # 追加信任的只读/查询工具（默认未识别的 MCP 工具会被拒绝）
    allowTools:
      - mcp__docs__search_docs
      - mcp__metrics__query_range
    # 在默认允许列表基础上额外禁止；优先级高于 allowTools
    denyTools:
      - web_fetch
    # 替换默认的中英文问答规则（推送进系统提示词）
    # section: |
    #   You are in Q&A mode. Only read-only tools are allowed.
```

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `section` | 非空字符串 | 内置中英双语说明 | 问答模式激活时加入系统提示词的规则文本。 |
| `allowTools` | 字符串数组 | `[]` | 额外允许的工具名，适合信任的只读 MCP/第三方查询工具；会绕过名称启发式判断。 |
| `denyTools` | 字符串数组 | `[]` | 额外禁止的工具名；即使在内置只读列表或 `allowTools` 中也会被拒绝。 |

## 状态与边界 / State and limits

- **状态来源**：投影 `qa-switch` 的状态为 `{ active, wanted, queuedTurn, openTurn, running }`，由现有事件按纯函数折叠。不写 `qa/mode` 之类的新事件，避免旧版本或恢复会话无法读取会话日志。
- **空闲时切换**：`/ask` 命令成功后状态立即为开启；下一轮模型请求的系统提示词和工具守卫都会看到开启。
- **运行中切换**：`command/done` 在同一轮内成功结算时写入 `wanted`；该轮内 `active` 不变，直到 `turn/end` 或下一次 `turn/start` 才应用。新轮开始时先应用状态，再组装系统提示词、进入工具调用，因此新轮从一开始就一致。
- **失败不生效**：命令返回错误或 RPC 失败时不会修改生效状态；运行中命令失败也不会覆盖已有的待切换请求。
- **只读是工具层约束，不是文件沙箱**：用户仍可手动修改文件；允许的 `read` 仍能读取沙箱允许范围内的文件。本插件不改变 DSH 的审批、沙箱或网络权限。
- **仅 Web/Desktop 输入区**：不提供 TUI/Headless 按钮；这些客户端仍可使用 `/ask` 命令（如果其适配器支持命令）。
- **子代理**：`subagent` 等工具在问答模式下被禁止；对已有子代理或后台任务，`wait_agent`、`list_agents`、`job_output`、`job_list` 等只读观察仍允许。
- **双用途 GitHub 工具**：如 `github_pr`、`github_issue`、`github_file` 同时包含查询与写入动作，保守地整项禁止；请改用 `web_fetch`/只读 API，或确认不会写入后通过 `allowTools` 自行承担风险放行。

## 验证 / Verification

- `npm test`：30 项 Node 内置测试全部通过，覆盖现代与 0.2.0 旧式投影适配、空闲/运行中开启关闭、下一轮生效、取消待切换、命令失败不改状态、默认拒绝/放行工具名、配置覆盖、`agent/created` 新 Agent、卸载恢复、重复安装和“绝不追加自定义事件类型”。
- `node --check index.js`、`node --check client.js`：语法通过。
- 接口核对来源：当前桌面安装的 DSH `0.4.0-rc.2` 运行时与包源码；npm 发布的 `@deepseek-ai/dsh`、`dsh-tools`、`dsh-session-projection`、`dsh-agent-loop`、`dsh-commands`、`dsh-system-prompt`、`dsh-client-locale`、`dsh-api-remotes`、`dsh-client-ui-conversation` 的 `0.2.0-rc.1` 与 `0.3.0-rc.5` 包，以及 `0.2.3-alpha.4` 的接口文档。
- **真实宿主运行验证（DSH 0.4.0-rc.2，隔离 profile）**：打包内容已安装到独立的 `qa-harness` profile；启动真实 Web 服务后，页面引导清单包含 `@local/dsh-qa-switch/client.js`（`immediately: true`）。通过已认证 RPC 验证：`commands/list` 中出现本插件 `/ask`；`session/list` 的投影包含 `qa-switch` 且初始为 `{ active: false, pending: false }`；执行 `/ask` 后为 `{ active: true, pending: false }`；非法参数 `/ask hello` 返回中英文用法错误且仍保持 `active: true`；`/ask off` 后 `active: false`；再次 `/ask` 恢复 `active: true`。会话事件水位随每次命令推进。
- **桌面端真实运行验证**：通过插件管理器把 `1.5.0` 包安装到当前 `desktop` profile（`@local/dsh-qa-switch` 1.5.0）。客户端按钮使用插槽注册的 `locale: NS` 注入 `t`、标准 `useProjection` 与注册项 `inject` 提供的 `toggleQaMode`；客户端 `inject` 同时声明 `remote` 与 `remote:commands`，因此 `ctx.remote.commands.execute` 在桌面端可用（此前只声明 `remote`，点击后远程命名空间为空，界面报“切换失败”）。安装后通过 DSH 客户端 `Slots.listSubTree` 检查 `conversation.input.left`：条目 `@local/dsh-qa-switch`（order 20）为 `active: true`，与官方 `agent-preset` 同列在输入框左侧工具行；客户端样式为半透明 `color-mix` 胶囊并由主题 token 派生。
- **验证边界**：本环境的桌面与浏览器窗口控制授权超时，未能通过截图逐像素检查按钮外观或人工点击；按钮存在性、位置与活动状态由宿主自身的 `Slots` 检查接口确认，开关行为由真实宿主 RPC 与 30 项自动化测试覆盖。未逐个小版本启动全部预发布版；“运行中切换下一轮生效、插话转下一轮排队”的行为由自动化测试覆盖，未在真实模型长回合中端到端演练。若遇到未列出的版本特定问题，请反馈 DSH 版本、插件日志和按钮/RPC 错误。

## 开发 / Development

```powershell
npm install --ignore-scripts
npm run check
npm pack --dry-run
```

文件：`index.js`（Host：投影、守卫、提示词、命令、插话重定向）、`client.js`（浏览器模块：本地化按钮与状态反馈）、`cordis.patch.yml`（组合包插入行）、`locale/*.json`（插件管理器元数据）、`icon.svg`（原创图标）、`test/`（测试，不进入打包）。

## 赞赏 / Support

如果这个插件对你有帮助，可以通过下面的微信收款码请作者喝杯咖啡。赞赏完全自愿，不影响插件功能。

If this plugin helps you, you can support the author with the WeChat Pay QR code below. Donations are entirely optional and do not affect plugin features.

![微信收款码](assets/payment-qr.png)
## 许可 / License

MIT
