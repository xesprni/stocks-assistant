# Stocks Assistant

[English](README.md) · 简体中文

Stocks Assistant 是一款可以自己部署的股票投研工作台，覆盖美股、港股和 A 股。你可以在这里跟踪自选股、记录持仓，也可以让 AI 对照自己的研究笔记读财报。等下一份财报公布时，再翻出上次的对话，看看当时的判断还站不站得住。

## 快速开始

先克隆仓库，再按需要选择 Docker Compose 或源码启动。

```sh
git clone https://github.com/xesprni/stocks-assistant.git
cd stocks-assistant
```

### 用 Docker Compose 启动

```sh
docker compose up -d --build
```

Compose 默认监听 `127.0.0.1:5175`，数据库和工作区文件保存在名为 `data` 的数据卷中。如果本机端口已被占用，可以在启动时设置 `STOCKS_ASSISTANT_PORT`。

### 从源码启动

后端使用 Python 3.12+ 和 `uv`。构建前端需要 Node.js 20+ 和 npm，运行前端测试需要 Node.js 22.15+。

在仓库根目录启动 API 服务。

```sh
uv sync --locked --python 3.12
uv run uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload
```

如果已有 Python 虚拟环境，也可以在其中用 `python -m pip install -e .` 安装后端，再按上面的参数直接运行 `uvicorn`。

再开一个终端，从仓库根目录启动前端。

```sh
cd frontend
npm ci
npm run dev -- --host 127.0.0.1
```

前端默认使用 `5175` 端口，Vite 会把 `/api` 请求转发到 `127.0.0.1:8001`。如果改了后端端口，记得一起更新代理地址。[Vite 配置](frontend/vite.config.ts)

### 第一次用助手读财报

在浏览器打开 [http://localhost:5175](http://localhost:5175)，按提示创建首个管理员账号。

1. 打开「配置 → 模型」。使用兼容 OpenAI 接口的服务时，选择支持工具调用的模型，填写模型名称、API 地址和密钥。如果使用 **Codex OAuth**，后端需要能读取 `codex login` 生成的登录文件。
2. 在「配置 → 数据源」用 OAuth 连接长桥账户，也可以填写 App Key、App Secret 和 Access Token。能查看哪些行情、财报和新闻，取决于这个账户的数据权限。[长桥接入说明](docs/longbridge.md)
3. 在「公司 → 添加公司」搜索 `AAPL.US`，把苹果加入自选。打开对话，试试下面这个问题。

> 看一下苹果（AAPL.US）最近两份年报。每年的经营活动现金流净额和净利润分别是多少？两者的差距扩大了还是缩小了？请列出财年、币种和数据来源。

## 行情、自选与持仓

- 打开「今日」可以查看指数行情、市场温度和最近 20 个交易日的成交额。美股、港股和 A 股的成交额分别取自 Cboe、港交所和同花顺，按当地币种显示。美股正式日表发布前，当天的数据会标为「盘后初值」。
- 在「公司」页给自选股分组、写备注。点开一家公司，可以看 K 线、分时、资金流向、财报、新闻和自己的持仓。看图时可以调整 BBI、MACD 等指标的计算周期，选择要显示的指标线和颜色。
- **财报雷达**可以从美股自选或手动输入的代码开始扫描。除了预期每股收益和营收，还能看到平值跨式期权价格隐含的波动幅度，以及过去最多 12 次财报披露前后的实际涨跌。结果可导出为独立的 HTML 报告。[财报雷达的计算口径](docs/earnings-radar.md)
- 在「组合」里按市场录入股数、成本和现金，就能看到每只股票的仓位和盈亏。每个市场收盘后，后端会保存当日的资产快照，缺少收盘价时会稍后重试。[收盘快照的估值与保存规则](docs/portfolio-snapshots.md)

行情和分析结果仅供研究参考，投资决策由你自己作出。

## 用自己的资料做研究

公司资料和研究笔记可以用 Markdown 放进「知识库」。如果你每季度都用同一份清单读财报，可以把清单写成带 YAML 文件头的 Markdown 技能。「记忆」通过 SQLite FTS5 按关键词查找过去的记录。在「配置 → 模型」接入支持 `/embeddings` 的服务后，也能找到措辞不同、意思相近的内容。向量服务暂时不可用时，仍然可以按关键词查询。

碰到涉及面广的问题，可以让几个子 Agent 分别分析基本面、技术面和风险。聊天窗口会显示各自的进度，打开「追踪」还能看到结论用到了哪些工具。在「配置 → Agent」可以选择可用工具，调整默认的 32 步上限和上下文预算。预算填 `0` 时，系统会按模型的上下文窗口估算。[子 Agent 的分工和权限](docs/multi-agents.md)

助手工作时，你可以补充当前问题，也可以把下一个问题排进队列。关掉页面后，任务会在原来的后端进程中继续，重新打开对话就能接着看。后端进程重启会结束正在执行的任务，并暂停队列。[对话排队、补充和恢复](docs/chat-inputs.md)

### 工具与扩展

- 要使用 `web_search` 搜索网页，在「配置 → 数据源」填写兼容博查搜索接口的 API Key。内置工具还可以读取网页、读写个人工作区文件，以及查询长桥行情、新闻和财报。
- 在本地把图表或报告导出为 PNG，先运行 `uv sync --extra rendering`，再运行 `uv run playwright install chromium` 安装浏览器。如果要生成图片或从图片里提取文字，可以在「配置 → 模型」分别为 `generate_image` 和 `ocr_image` 配置模型。[本地制图与图片检查](docs/local-rendering.md)
- 在「MCP」中可以添加工具服务器。远程服务可使用 Streamable HTTP，也兼容旧版 SSE。如果服务器提供 OAuth 自动发现信息，填入 URL 后按提示登录即可。管理员还可以通过 `stdio` 接入后端已安装的本地程序。

<details>
<summary>MCP 服务器配置示例</summary>

MCP 页面的 JSON 配置以服务器名称为键，把下面的网址换成自己的服务地址即可。

```json
{
  "research": {
    "transport": "streamable_http",
    "url": "https://example.com/mcp"
  }
}
```

</details>

## 股价提醒与定时报告

### 在 iPhone 上接收股价提醒

也可以直接在聊天里说「腾讯控股跌到 400 港元时提醒我」。助手通过 `price_alerts` 查询、设置、重新开启或删除你自己的提醒，和「公司 → 股价提醒」使用同一份列表。单独调整止损价会保留已有的目标价。

在「公司 → 股价提醒」按股票的报价币种填写目标价、止损价，可以只填其中一项。只要后端开着，网页关掉也能收到提醒。后端约每 30 秒检查一次常规交易时段的成交价，只看设置提醒后产生、距检查时间不超过 20 分钟的报价。每个条件触发一次后，可以在列表里重新开启。如果股价只在两次检查之间短暂触价，可能会错过提醒。

在 iOS 16.4 或更新版本，用 Safari 打开工作台的 HTTPS 地址，点「分享 → 添加到主屏幕」。从主屏幕打开并登录，在「股价提醒」中点「开启本机通知」，再用「发送测试通知」确认手机可以收到。

### 定时报告与 Telegram

在「定时任务」中可以安排一次性任务、设置固定间隔，或填写 cron 表达式。例如，让助手每周五整理自选公司的新闻，周末再打开运行记录读报告。任务出错时也能在记录里看到原因。

要把报告发到 Telegram，在「配置 → 通知渠道」启用 Telegram，填写 Bot Token 和 Chat ID，再为对应任务开启 Telegram 通知。每次最多附 10 张图片。可以填 Telegram 能访问的网址，也可以填任务所属用户工作区中的路径，例如 `charts/weekly.png`。本地图片支持 PNG 和 JPEG，每张最大 10 MB。

<details>
<summary>通过 API 创建带 Telegram 配图的周报</summary>

假设工作区里已有 `charts/weekly.png`，向 `POST /api/v1/scheduler/tasks` 提交以下内容，就能在每周五的报告里附上这张图。

```json
{
  "name": "自选股周报",
  "prompt": "整理本周自选公司的新闻，为每条新闻附上原文链接。",
  "schedule": "0 17 * * 5",
  "notify_telegram": true,
  "telegram_photos": ["charts/weekly.png"]
}
```

要用已保存的渠道配置测试发送，可向 `POST /api/v1/config/telegram/test` 提交 `message` 和 `photos`。

</details>

## 账号、数据与备份

- 管理员可以管理用户和角色。本机可通过回环地址登录，远程访问工作台请使用 HTTPS。要启用双重验证，在「安全」中用验证器扫描二维码，输入六位动态码确认。页面会一次性显示 10 个恢复码，请在这时保存好。
- 应用配置和个人设置保存在 SQLite 中。数据库默认位于 `~/stocks-assistant/stocks-assistant.db`，可以在启动后端前用 `STOCKS_ASSISTANT_DB_PATH` 更改路径。新数据库首次加载时可以从仓库根目录的旧版 `config.json` 导入一次配置，之后通过「配置」页面或 API 修改。
- 备份时，数据库和工作区都要保存，各用户的文件位于 `workspace_dir/users/{user_id}/` 下。匹配的加密密钥应单独备份，默认路径是在数据库文件名后加 `.key`。恢复时把密钥文件权限设为 `0600`。如需把密钥放在独立卷上，用 `STOCKS_ASSISTANT_KEY_FILE` 指向已有密钥文件。长桥 OAuth 的登录凭据另存于后端运行账号的 `~/.longbridge/` 目录中。
- Shell 工具 `bash` 默认关闭。使用者需要 `tools:execute` 权限，后端要以非 root 账号运行。macOS 下使用系统沙箱，Linux 下需要 bubblewrap 和可用的用户命名空间。

## 开发与验证

FastAPI 路由在 `app/api/`，业务逻辑在 `app/core/`，Pydantic 模型在 `app/schemas/`。前端使用 React 和 TypeScript，源码在 `frontend/src/`，由 Vite 构建。[后端架构与扩展约定](docs/architecture-boundaries.md) · [前端架构与多语言](docs/frontend-architecture.md)

从仓库根目录运行以下命令。后端脚本会执行 Ruff、mypy、pytest 和部署脚本语法检查。前端命令会运行测试并构建生产版本。

```sh
bash scripts/check_backend.sh
cd frontend
npm test
npm run build
```

浏览器测试使用 Playwright。[浏览器测试环境](frontend/tests/README.md)

在 Debian 或 Ubuntu VPS 上部署或更新时，可查看脚本开头的配置项，其中 `PYTHON_BIN` 用于指定 Python 3.12 或更新版本的解释器。[VPS 部署](scripts/deploy_vps.sh) · [VPS 更新](scripts/update_vps.sh)

### API 速查

API 的公共前缀是 `/api/v1`，健康检查 `GET /api/v1/health` 可直接访问。按源码方式启动后端后，可以在交互式文档中查看请求参数和响应模型。[打开 API 文档](http://127.0.0.1:8001/docs)

| 用途 | `/api/v1` 下的路由前缀 |
| --- | --- |
| 行情与组合 | `/dashboard`、`/market`、`/watchlist`、`/price-alerts`、`/portfolio`、`/fundamentals`、`/news` |
| 对话与研究 | `/agent`、`/memory`、`/knowledge`、`/skills`、`/tracing` |
| 工具与任务 | `/tools`、`/mcp`、`/scheduler` |
| 账号与配置 | `/auth`、`/users`、`/roles`、`/config`、`/telemetry` |

## 许可证

MIT
