# Stocks Assistant

面向股票投研、行情跟踪和个人资产管理的 AI Agent 工作台。Stocks Assistant 把聊天式智能体、Longbridge 行情与财报数据、自选股/持仓管理、长期记忆、知识库、技能系统和定时任务整合到一个可本地部署的服务里，让日常投研从“临时问答”升级为“持续沉淀、可追踪、可复用”的研究流程。

它适合希望搭建个人投研中枢的投资者、需要自动化收集信息的研究人员，以及想把 AI Agent 能力接入自有交易/研究工作流的开发者。系统侧重于辅助研究、信息整理和决策复盘，不构成投资建议。

## 业务价值

- **把投研流程搬进一个工作台**：从自选股、实时行情、K 线、分时、新闻、财报到 AI 分析，减少在多个工具之间来回切换
- **让 AI 不只会聊天，还会做事**：Agent 可以搜索网页、读取知识库、查询财报、调用工具、并行委派子 Agent，再把结果汇总成可读结论
- **让研究结论长期沉淀**：长期记忆会保存偏好、历史判断、复盘结论和知识片段，后续分析可以自动带上上下文
- **让监控任务自动发生**：通过定时任务每天/每周自动生成市场摘要、持仓复盘或个股跟踪报告，并可推送到 Telegram
- **让系统可扩展、可私有化**：后端基于 FastAPI，工具可通过 MCP 扩展，数据和记忆保存在本地工作空间，适合二次开发和私有部署

## 功能特性

- **AI 对话** — 支持同步响应与 SSE 流式输出，展示思考进度、工具调用、子 Agent 执行过程和最终结论
- **多 Agent 编排** — 主 Agent 可通过 `delegate_agent` 并行委派基本面研究、技术面分析、新闻梳理和风险审查
- **行情监控** — 支持指数报价、自选股报价、K 线、分时、资金流向、市场温度和刷新间隔配置
- **自选股管理** — 支持美股、A 股、港股分类管理，Longbridge 搜索添加、自选分组、组合筛选、备注和排序
- **股价提醒** — 支持目标价、止损价和 iPhone 锁屏推送，后端在网页关闭后继续监控
- **持仓管理** — 支持美股/A 股/港股持仓与现金管理，提供搜索、盈亏筛选、详情抽屉、资产分布和盈亏贡献图；资产快照按各市场交易日收盘后自动保存到账户，缺少行情时延后采集，详见[收盘快照](docs/portfolio-snapshots.md)
- **公司页面** — 通过 `/security/:symbol/:tab` 查看图表、财务、新闻和持仓。在 K 线工具栏或「设置 → 行情」打开「指标设置」，可调整 BBI 的四个均线周期、MACD 的快慢与信号周期等计算参数，单独设置每条指标线的颜色和显隐。设置按账号保存。
- **财报与基本面** — 通过 Longbridge SDK 查询标准化利润表、资产负债表、现金流量表，供页面展示和 Agent 分析
- **财报雷达** — 美股自选/手动清单扫描财报日期、预期 EPS/营收、ATM 跨式隐含波动和近 12 季实际涨跌，支持 IV/HV30、比值分档与 HTML 导出，详见[使用与计算口径](docs/earnings-radar.md)
- **新闻跟踪** — 查询标的相关新闻，适合从自选股或单个 symbol 快速进入事件驱动分析
- **长期记忆** — 持久化对话记忆，支持向量语义搜索、FTS5 关键词检索、自动摘要和用户级隔离
- **知识库** — 基于 Markdown 文件的知识管理，支持目录树、内容读取、索引同步和知识图谱浏览
- **技能系统** — Markdown + frontmatter 格式定义分析技能，运行时动态加载、切换和刷新
- **工具系统** — 内置 Web 搜索、网页抓取、文件读写、Bash、记忆检索、财报查询等工具，并支持 MCP 协议扩展
- **任务调度** — 支持 Cron、固定间隔和一次性任务，可自动运行 Agent prompt、保存执行记录并发送 Telegram 通知
- **多用户与权限** — 支持首次初始化、登录、可选 TOTP 双重验证（2FA）、刷新令牌、用户管理、角色管理和细粒度权限控制
- **Agent Tracing** — 记录会话中的工具调用链、子 Agent 执行和任务路径，便于复盘与调试

## 业务功能全景

### AI 投研助手

Stocks Assistant 的核心不是普通聊天框，而是一个能调用工具的投研 Agent。你可以直接提出业务问题，例如“分析一下 AAPL.US 的基本面和近期风险”“每天开盘前整理我的自选股新闻”“对比两家公司现金流质量”。Agent 会根据问题自动检索记忆、读取知识库、抓取网页、查询财报或委派子任务，再把多来源信息整理成结论。

复杂问题可以拆给多个子 Agent 并行执行：一个负责资料收集，一个负责财报指标，一个负责风险审查，一个负责最终归纳。前端通过流式事件展示进度，后台通过 tracing 保存调用链，研究过程可追踪、可复盘。

多 Agent 支持任务排队、依赖关系（`depends_on`）和共享数据上下文（`shared_context`）。默认一批最多 12 项任务、同一主任务最多并行 3 个子 Agent，每项执行时限 180 秒；停止信号、工具/技能权限和来源/图片产物均沿父子链路传递。使用方式与边界见 [多 Agent 协作文档](docs/multi-agents.md)。

聊天生成任务独立于浏览器的 SSE 连接：断网、刷新或切换会话后，任务会继续执行并保存结果；重新打开会话可恢复生成进度。前端通过请求 ID 防止重连重复提交，按事件序号补收遗漏内容。只有点击“停止生成”才会请求取消，任务退出前不能清空、删除或向同一会话提交新问题。模型服务连接暂时中断时，只重试当前模型调用，保留此前已完成的工具结果。

流式恢复目前适用于单个后端进程（默认部署方式），完成后的公开事件缓存保留 1 小时；最终回复仍保存在会话数据库中。后端进程重启会终止尚未完成的任务，暂不支持跨进程恢复。接口包括 `POST /api/v1/agent/stream`（`request_id`、`after_event_id`）、`GET /api/v1/agent/runs/{run_id}/stream` 和 `POST /api/v1/agent/runs/{run_id}/cancel`；会话详情通过 `active_run` 返回仍在执行的任务。

### 行情监控中心

行情模块围绕“盘面概览 + 自选股跟踪”设计。系统可以配置关注指数，拉取指数报价；也可以基于自选股列表拉取个股报价，展示最新价、涨跌额、涨跌幅、开高低收、成交量和成交额等字段。对于单个标的，还支持日/周/月 K 线、当日分时、当日资金净流入时序以及市场温度数据，帮助快速判断市场环境和标的状态。

首页的「市场成交额」展示最近 20 个已公布交易日的每日成交金额。美股按美元汇总各交易所和场外交易报告设施的成交额，港股按港元合计主板与 GEM 的证券成交额（含 ETF、权证等），A 股按人民币展示沪深京全 A 成交额。图中标明币种、最新交易日和来源。[Cboe 市场统计](https://www.cboe.com/markets/us/equities/market-statistics/historical-market-volume) · [港交所主板日报](https://www.hkex.com.hk/eng/stat/smstat/dayquot/qtn.asp) · [港交所 GEM 日报](https://www.hkex.com.hk/eng/stat/smstat/dayquot/gem/qtn.asp) · [同花顺全 A](https://q.10jqka.com.cn/thshy/detail/code/883957/)

美股日表更新前，首页可展示 Cboe 在美东时间 16:00 或之后发布的当日累计成交额，并标明「盘后初值」及数据时间。正式日表发布后，同一交易日会更新为归档金额。[Cboe 全市场当日汇总](https://www.cboe.com/us/equities/market_share/market/all/)

### 自选股与持仓管理

自选股支持美股、A 股、港股分类，使用 Longbridge 搜索添加标的，保留交易所、币种、最新报价、涨跌信息和个人备注。列表支持排序，适合把“重点跟踪”“观察中”“待复盘”的标的沉淀到一个稳定入口。

持仓模块面向资产跟踪，支持美股、A 股和港股市场，记录 symbol、名称、持股数量、成本价、备注和市场总资金。系统会结合实时行情计算当前价格、市值、仓位比例、盈亏比例、总资产和现金比例，让 AI 分析不仅停留在观点层面，也能结合你的实际仓位。

### iPhone 股价提醒

在「自选股 → 股价提醒」选择或输入带市场后缀的股票代码，填写目标价、止损价或两者。价格使用标的报价币种。常规时段成交价达到或超过目标价、达到或低于止损价时，对应条件独立触发一次，可在提醒列表中重新开启。

在 iOS 16.4 或更新版本，用 Safari 打开工作台的 HTTPS 地址，点「分享 → 添加到主屏幕」。从主屏幕打开、登录后，在「股价提醒」点「开启本机通知」，允许后可用「发送测试通知」验证。每台手机独立订阅，退出该设备的登录会话后推送停止。iPhone 锁屏通知由 Apple 推送服务（APNs）投递。[Apple Web Push 说明](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

后端需持续运行，并能访问长桥与推送服务。后台约每 30 秒按用户查询一次常规时段最新成交价，仅处理设置后产生且不超过 20 分钟的报价。提醒显示原始行情时间；两次采样之间短暂触价可能错过。触发状态和各设备的待发消息保存在应用 SQLite 中，临时投递失败会重试。

### 财报、新闻与基本面研究

基本面模块通过 Longbridge SDK 获取标准化财务报表，覆盖利润表、资产负债表和现金流量表。你可以在页面查看财报，也可以让 Agent 结合财报数据回答“收入增长质量如何”“现金流是否支撑利润”“资产负债表有哪些风险”等问题。

新闻模块支持按标的拉取新闻列表，包含标题、摘要、链接、发布时间和互动数据。结合定时任务后，可以把“每日跟踪自选股重大新闻并生成摘要”变成自动化流程。

### 记忆、知识库与技能沉淀

长期记忆用于保存对话中值得复用的信息，例如你的投资偏好、关注行业、历史判断、复盘结论和常用分析框架。系统使用 SQLite + FTS5 + 向量检索做混合搜索，并支持按时间衰减权重，让近期且相关的信息更容易被 Agent 找到。

知识库面向结构化资料沉淀，可以把行业研究、公司资料、交易规则、个人方法论放入工作空间的 Markdown 文件中。技能系统则适合把固定分析方法封装成可切换的 Markdown 技能，例如“成长股分析”“财报质量检查”“风险清单审查”，让 Agent 以更稳定的方式执行你的研究套路。

### 自动化监控与通知

调度系统可以把投研动作变成后台任务：每天早上生成市场观察，每周复盘持仓，每隔一段时间检查自选股新闻，或在指定时间运行一次研究 prompt。任务支持 Cron、间隔和一次性执行，并保存运行记录、状态、耗时、错误和输出预览。配置 Telegram 后，任务结果可以自动推送到 Telegram 对话。

Telegram 通知支持文字和图片。在配置页的 Telegram 测试区、定时任务的 Telegram 图片字段中，每行填写一个图片 HTTP(S) URL 或当前用户工作空间内的图片路径。支持仅图片测试；短文字作为第一张图片说明，长文字会完整分段发送，再依次发送图片。每次最多 10 张，本地附件支持 PNG/JPEG、每张最大 10 MB。图片链接由 Telegram 服务器读取，应使用其可访问的地址；本地路径指后端服务器文件，不是浏览器所在电脑的文件上传。

图片路径相对于 `workspace_dir/users/{user_id}/`，也可使用该目录内的绝对路径；越界路径、指向目录外的符号链接和非图片文件会被拒绝。任务可以先生成图表，例如写入 `charts/daily.png`，执行完成后再读取并发送。没有用户归属的旧任务只允许远程图片。

配置测试 API `POST /api/v1/config/telegram/test` 示例：

```json
{"message": "今日市场图表", "photos": ["charts/daily.png", "https://example.com/chart.jpg"]}
```

定时任务创建/更新 API 与 Agent 的 `scheduler` 工具均支持 `telegram_photos`，执行时需要启用 `notify_telegram`：

```json
{
  "name": "每日图表",
  "prompt": "生成市场摘要并将图表保存到 charts/daily.png",
  "schedule": "0 9 * * *",
  "notify_telegram": true,
  "telegram_photos": ["charts/daily.png"]
}
```

任务响应中的图片列表位于 `metadata.telegram_photos`。更新时省略 `telegram_photos` 会保留原附件，传 `[]` 会清空。正文中的 Markdown 图片语法仍按文字处理，需要发送的图片应明确加入图片列表。图片尺寸、远程抓取及格式限制以 [Telegram sendPhoto 文档](https://core.telegram.org/bots/api#sendphoto) 为准。

## 典型使用场景

- **盘前准备**：自动汇总主要指数、市场温度、自选股新闻和隔夜重要事件，生成开盘前简报
- **个股深度研究**：并行分析财报、新闻、行业资料和风险点，输出结构化投资备忘录
- **持仓复盘**：结合实际仓位、成本和当前行情，检查盈亏、仓位暴露和需要关注的风险
- **长期跟踪**：把每次研究结论写入记忆，后续再问同一家公司时自动带上历史判断
- **知识库问答**：把研报、规则、策略文档沉淀为 Markdown，让 Agent 基于自己的资料库回答问题
- **自动提醒**：定时运行 Agent 任务，将市场摘要、标的新闻或复盘报告推送到 Telegram

## 内置工具

| 工具 | 说明 |
|------|------|
| `web_search` | 网络搜索 |
| `web_fetch` | 网页内容抓取 |
| `read_file` | 读取文件 |
| `write_file` | 写入文件 |
| `render_image` | 在本地把 HTML/CSS/SVG 导出为默认 2400 px 宽 PNG，自动高度并返回排版诊断与检查图 |
| `view_image` | 把用户工作空间内的 PNG/JPEG 交给视觉模型检查 |
| `generate_image` | 调用独立生图模型生成 PNG，可在聊天和定时任务记录中预览、下载 |
| `ocr_image` | 调用独立视觉模型识别工作区 PNG/JPEG，返回原文、表格和文件来源 |
| `bash` | 执行 Shell 命令 |
| `memory_search` | 语义搜索记忆 |
| `memory_get` | 获取记忆内容 |
| `get_financial_reports` | 通过 Longbridge SDK 查询利润表、资产负债表、现金流量表 |
| `get_longbridge_capital_flow` | 通过 Longbridge SDK 查询标的当日资金净流入时序 |
| `delegate_agent` | 批量委派智能体执行独立研究/分析任务 |

本地制图需安装可选依赖和 Chromium：`uv sync --extra rendering`、`uv run playwright install chromium`。支持聊天内预览、下载和历史回看；调用协议、中文字体、工作空间隔离与视觉检查流程见 [本地制图文档](docs/local-rendering.md)。

在**设置 → 模型**中分别填写图片生成、OCR 的模型 ID、API 地址及服务所需密钥。生图服务须通过 `/images/generations` 返回 `data[0].b64_json` 格式的 PNG。OCR 服务须支持带图片输入的 `/chat/completions`。两个模型都可搭配纯文本主模型使用。[图片生成接口](https://developers.openai.com/api/reference/resources/images/methods/generate) · [视觉输入协议](https://developers.openai.com/api/docs/guides/images-vision)

在聊天或定时任务提示词中可写「让图像专员识别 `reports/latest.png` 中的营收表，保留币种和单位，再分析变化」。图片路径相对于任务所属用户的服务端工作区。角色配置和生图示例见[多 Agent 委派与协作](docs/multi-agents.md)。

## 快速开始

### 环境要求

- Python >= 3.12
- Node.js >= 20 与 npm（用于前端工作台）

### 安装

```bash
# 克隆项目
git clone https://github.com/xesprni/stocks-assistant.git
cd stocks-assistant

# 安装运行及开发依赖（推荐）
uv sync --python 3.12

# 备用方式：使用 Python 3.12+ 创建虚拟环境后安装运行依赖
python3.12 -m venv .venv
.venv/bin/python -m pip install -e .
```

前端依赖：

```bash
cd frontend
npm install
```

### 后端检查

```bash
# 格式、静态规则、渐进类型检查、完整测试和部署脚本语法检查
bash scripts/check_backend.sh

# 单独运行测试
uv run pytest
```

Ruff 统一使用 Python 3.12、100 字符行宽以及 `E4/E7/E9/F/I/UP/B/SIM` 规则。
新抽出的辅助、转换和计算模块纳入严格 mypy，检查范围在 `pyproject.toml` 中显式维护；
外部 SDK 和其余既有动态模块逐步扩展覆盖。测试默认使用临时数据库和工作空间，
不会迁移仓库本地配置或使用实际应用数据库。

前端验证使用 `cd frontend && npm test && npm run build`，统一执行 Node/TypeScript 回归测试和生产构建。
新增工具、配置依赖、持仓计算及页面控制器时，参照[架构边界与扩展约定](docs/architecture-boundaries.md)。

VPS 部署和更新要求选定解释器及已有 `.venv` 均为 Python 3.12+，可通过
`PYTHON_BIN=/usr/bin/python3.12` 指定解释器。旧虚拟环境需要先按维护流程重建；
脚本会在源码切换前拒绝不兼容环境。首次跨版本更新应运行本版本的更新脚本，
避免旧的 `stocks-assistant-update` 命令跳过新增检查。

### 配置

业务配置统一保存在应用级 SQLite 中。首次启动后完成管理员初始化，再到 **Settings / 设置** 页面配置模型、Embedding、Longbridge、网页搜索和通知渠道；页面顶部会显示依赖状态，并提供只读连接测试。配置修改后自动保存，也可使用“立即保存”；保存失败时页面保留错误提示并支持重试。

主 Agent 默认每次任务最多执行 32 步，对话历史超过 40 轮时触发裁剪。在「设置 → Agent」中，上下文输入预算填 `0` 时，系统按当前模型窗口预留至少 10% 给输出，再以 256,000 token 为自动裁剪阈值的上限。裁剪会保留当前任务的用户输入和工具结果。无法识别的部署按 32,000 token 窗口估算，可填写网关的实际输入预算。温度留空、单次输出上限填 `0` 时使用模型默认值。升级后，已保存的系统和个人参数继续生效。

未指定模型时，API Key 模式使用支持 Chat Completions 和工具调用的 `gpt-5.4-mini`，Codex OAuth 模式使用 `gpt-6.2-sol`。可用模型取决于服务商和账户。[GPT-5.4 mini 模型规格](https://developers.openai.com/api/docs/models/gpt-5.4-mini) · [Codex 模型说明](https://developers.openai.com/codex/models/)

记忆的语义检索需要单独支持 `/embeddings` 的服务；对话模型可用不代表其套餐包含向量接口。Embedding Key 留空会复用对话模型 Key，使用 Coding Plan 时请核对这一点，并为语义检索配置匹配的 Embedding Base、模型和 Key。向量接口限流或不可用时，记忆仍会保存并建立本地关键词索引；冷却期间不再发送向量请求，服务恢复后的搜索会自动补齐向量。


应用数据库默认位于 `~/stocks-assistant/stocks-assistant.db`。只有 `STOCKS_ASSISTANT_DB_PATH` 是启动级环境变量，可用于更改数据库位置。旧版 `config.json` 仅在数据库尚无配置时作为一次性迁移来源，`APP_*` 不再覆盖业务配置。

如需使用 Codex 的 ChatGPT OAuth 登录态，先在本机执行 `codex login`，然后在设置页选择 `OpenAI Responses + Codex OAuth`。如需启用行情、财报、标的新闻和公司洞察，请保存 Longbridge App Key、App Secret 与 Access Token；网页搜索需要 Search API Key；Telegram 为可选通知渠道。

### 账号双重验证（2FA）

在「安全中心」或「设置 → 账号安全」中启用双重验证：验证当前密码，用验证器应用扫描绑定二维码（基于时间/TOTP），再输入六位验证码确认。二维码在浏览器本地生成，绑定操作 10 分钟内有效；完成绑定后会显示 10 条一次性恢复码，请安全保存，页面关闭后无法再次查看。

启用后，登录、会话重新认证、修改密码及关闭 2FA 都需要验证码或未使用的恢复码。启用时会退出其他设备，当前设备保持登录。未启用的账号保留原有密码登录和改密流程；管理员通用改密接口不能绕过已启用账号的 2FA。密钥加密保存，恢复码仅保存摘要；验证码不可重复使用，连续 5 次验证失败后需等待 5 分钟。

登录及会话重新认证默认显示六位动态码方框，支持整组粘贴，填满后自动登录。点击「使用恢复码」后会切换到独立输入框，填写恢复码后点击登录。

如果验证器不可用，可用一条恢复码完成登录，再用另一条未使用的恢复码关闭 2FA 并重新绑定。验证码刚使用过时，等待验证器生成下一组后再进行下一项安全操作。

### 多 Agent 编排

默认启用 `delegate_agent` 工具。主 Agent 会在复杂任务中把可分离的工作流委派给配置好的智能体角色，例如基本面、技术面和风险审查并行分析后再汇总：

```json
{
  "multi_agent_enabled": true,
  "multi_agent_max_parallel_agents": 3,
  "multi_agent_default_max_steps": 8,
  "multi_agent_max_depth": 1,
  "multi_agent_dangerous_tools": ["bash", "write_file", "scheduler"],
  "multi_agent_roles": {
    "researcher": {
      "description": "Gather facts and source context.",
      "system_prompt": "You are a focused research sub-agent. Return a concise evidence-grounded brief.",
      "tool_allowlist": ["web_search", "web_fetch", "knowledge_search", "knowledge_get", "get_financial_reports", "get_security_news", "get_security_insights"],
      "max_steps": 8,
      "allow_dangerous_tools": false
    }
  }
}
```

示例提问：

```text
请并行委派基本面、技术面、风险审查三个子任务分析 AAPL.US，然后给我一个综合观点。
```

智能体的过程会通过 SSE `subagent_*` 事件显示在聊天进度和 Agent Tracing 中；主聊天正文只保留主 Agent 的最终汇总。

### 启动服务

后端服务：

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```

启动后访问 [http://localhost:8000/docs](http://localhost:8000/docs) 查看 API 文档。

前端工作台：

```bash
cd frontend
npm run dev
```

Vite 默认启动在 [http://localhost:5175](http://localhost:5175)，`/api` 的代理目标由 `frontend/vite.config.ts` 配置，请确保它与后端服务端口一致。

开发环境默认使用正常的首次初始化和登录流程。仅在本机需要开发管理员时，分别在两个终端启动后端和前端，并绑定回环地址。

```bash
STOCKS_ASSISTANT_DEV_AUTH=1 uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload
```

```bash
cd frontend
VITE_DEV_AUTH_BYPASS=true npm run dev -- --host 127.0.0.1
```

## API 路由

| 前缀 | 说明 |
|------|------|
| `GET /api/v1/health` | 健康检查 |
| `/api/v1/auth` | 首次初始化、登录、刷新令牌、退出登录、当前用户、修改密码 |
| `/api/v1/agent` | Agent 对话（同步 / SSE 流式） |
| `/api/v1/memory` | 记忆管理（搜索 / 添加 / 同步） |
| `/api/v1/knowledge` | 知识库（目录树 / 内容 / 图谱） |
| `/api/v1/skills` | 技能管理（列表 / 切换 / 刷新） |
| `/api/v1/tools` | 工具管理（列表 / 执行） |
| `/api/v1/config` | 应用配置、依赖就绪状态与连接测试 |
| `/api/v1/telemetry` | 用户明确开启后的本地匿名产品事件 |
| `/api/v1/scheduler` | 调度任务 CRUD |
| `/api/v1/fundamentals` | Longbridge 基本面财报数据 |
| `/api/v1/watchlist` | 自选股列表、Longbridge 标的搜索、排序和删除 |
| `/api/v1/price-alerts` | 个人目标价与止损价、设备订阅、测试通知和重新监控 |
| `/api/v1/portfolio` | 持仓列表、资产设置、实时估值、仓位和盈亏计算 |
| `/api/v1/market` | 指数/个股报价、K 线、分时、资金流向、市场温度和行情配置 |
| `/api/v1/news` | 标的相关新闻列表 |
| `/api/v1/mcp` | MCP 服务器配置、连接状态和 OAuth 回调 |
| `/api/v1/tracing` | Agent 调用链和子任务追踪 |
| `/api/v1/users` | 用户管理 |
| `/api/v1/roles` | 角色和权限管理 |

## 项目结构

```
app/
├── main.py              # FastAPI 应用入口
├── config.py            # 配置管理（pydantic-settings）
├── deps.py              # 依赖注入
├── api/                 # HTTP 路由层
│   ├── agent.py
│   ├── auth.py
│   ├── config.py
│   ├── fundamentals.py
│   ├── memory.py
│   ├── market.py
│   ├── mcp.py
│   ├── news.py
│   ├── portfolio.py
│   ├── knowledge.py
│   ├── skills.py
│   ├── tools.py
│   ├── scheduler.py
│   ├── tracing.py
│   ├── users.py
│   └── watchlist.py
├── core/                # 业务逻辑层
│   ├── agent/           # Agent 执行引擎
│   ├── app_store.py     # 应用级 SQLite 存储（用户、角色、调度等）
│   ├── fundamentals/    # Longbridge 财报数据服务
│   ├── market/          # 行情监控服务
│   ├── memory/          # 记忆系统（向量存储 / 摘要 / 分块）
│   ├── news/            # 标的新闻服务
│   ├── portfolio/       # 持仓服务
│   ├── knowledge/       # 知识库服务
│   ├── notifications/   # Telegram 等通知能力
│   ├── session/         # 聊天会话存储
│   ├── skills/          # 技能加载器
│   ├── tracing/         # Agent 调用链追踪
│   ├── tools/           # 工具基类与内置工具
│   │   ├── mcp/         # MCP 协议工具适配
│   │   └── scheduler/   # 调度服务
│   ├── watchlist/       # 自选股服务
│   └── llm/             # LLM 提供商封装
└── schemas/             # Pydantic 数据模型
docs/                    # 文档
workspace/               # 运行时工作空间（记忆 / 知识 / 技能）
```

## MCP 扩展

在设置页的 MCP Servers 编辑器中配置服务器以扩展工具能力，例如：

```json
{
  "mcp_servers": {
    "longbridge": {
      "transport": "streamable_http",
      "url": "https://openapi.longbridge.com/mcp"
    },
    "remote-server": {
      "transport": "streamable_http",
      "url": "https://example.com/mcp",
      "auth": {
        "type": "bearer",
        "token": "your-oauth-access-token"
      }
    },
    "oauth-client-credentials-server": {
      "transport": "streamable_http",
      "url": "https://example.com/mcp",
      "auth": {
        "type": "oauth_client_credentials",
        "token_url": "https://example.com/oauth/token",
        "client_id": "your-client-id",
        "client_secret": "your-client-secret",
        "scope": "search"
      }
    },
    "local-server": {
      "transport": "stdio",
      "command": "/usr/bin/research-mcp",
      "args": []
    }
  }
}
```

HTTP MCP servers use the standard Streamable HTTP transport. Servers that advertise OAuth through the MCP protected-resource metadata flow can be configured with only `url`; the UI will show `login required` and a Login button. Legacy SSE is still supported with `"transport": "sse"` for older servers.

## License

MIT


### 数据库与加密密钥备份

首次启动会把旧数据库内的 Fernet 密钥迁移至数据库旁的 `<数据库文件名>.key`。服务账号需要对数据库目录有写权限。恢复时同时恢复数据库与匹配的密钥文件，并把密钥权限设为 `0600`。需要独立密钥卷时，通过启动环境变量 `STOCKS_ASSISTANT_KEY_FILE` 指定预先放置的同一份 Fernet 密钥。请将密钥与数据库分开备份，历史备份仍需按含明文凭据的备份管理。

浏览器在 HTTPS 或本地回环地址上登录，刷新令牌保存在 HttpOnly Cookie 中。命令行客户端可继续使用原有 JSON 令牌协议。通用 shell 默认关闭，启用时要求具备 `tools:execute` 的用户、非 root 服务账号，以及 macOS 的系统沙箱或 Linux 的 bubblewrap 和可用的用户命名空间。Docker 镜像已包含 bubblewrap；容器策略禁止创建子命名空间时，本地进程工具会拒绝执行。

本地 stdio MCP 仅管理员可配置和启动。请预先安装服务器程序；每个服务使用独立的 `.mcp-work` 子目录，网络受限。需要互联网的 MCP 可配置为 HTTP 传输。MCP OAuth 凭据绑定服务器地址和客户端配置，旧版凭据需要重新授权。授权服务需要在浏览器回调中原样返回一次性 state。
