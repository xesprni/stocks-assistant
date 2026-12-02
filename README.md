# Stocks Assistant

English · [简体中文](README.zh-CN.md)

Stocks Assistant is a self-hosted workspace for researching U.S., Hong Kong, and mainland Chinese stocks. Keep a watchlist, track your holdings, and ask an AI assistant to read a company’s financial statements alongside your own notes. When the next earnings report comes out, you can reopen the conversation and see how your earlier assumptions held up.

## Quick start

Clone the repository, then choose Docker Compose or a source install.

```sh
git clone https://github.com/xesprni/stocks-assistant.git
cd stocks-assistant
```

### With Docker Compose

```sh
docker compose up -d --build
```

Compose listens on `127.0.0.1:5175` and keeps the database and workspace in the `data` volume. Set `STOCKS_ASSISTANT_PORT` when starting Compose to use a different host port.

### From source

Use Python 3.12+ and `uv` for the API. The frontend builds with Node.js 20+ and npm. Its tests require Node.js 22.15+.

Start the API from the repository root.

```sh
uv sync --locked --python 3.12
uv run uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload
```

If you already use a Python virtual environment, `python -m pip install -e .` installs the backend there. You can then invoke `uvicorn` directly with the arguments above.

In a second terminal, start the frontend from the repository root.

```sh
cd frontend
npm ci
npm run dev -- --host 127.0.0.1
```

Vite serves the app on port `5175` and forwards `/api` requests to `127.0.0.1:8001`. If you change the backend port, update the proxy target too. [Vite configuration](frontend/vite.config.ts)

### Your first research question

Create the first administrator account at [http://localhost:5175](http://localhost:5175).

1. Open **Config → Model**. For an OpenAI-compatible provider, enter the API base URL, the name of a model that supports tool calls, and your API key. If you use **Codex OAuth**, the backend needs access to the login file created by `codex login`.
2. Open **Config → Data Sources** and connect your Longbridge account with OAuth, or enter your App Key, App Secret, and Access Token. Your account’s data permissions determine which quotes, financial statements, and news you can retrieve. [Longbridge integration notes](docs/longbridge.md)
3. Open **Companies → Add company**, search for `AAPL.US`, and add Apple to your watchlist. Try this question in chat.

> Compare operating cash flow with net income in Apple’s two most recent annual reports (AAPL.US). How did the gap change? Give the fiscal year, currency, and source for each pair of figures.

## Markets and portfolios

- **Today** shows index quotes, market temperature, and 20 trading days of turnover in each market’s currency. Turnover comes from Cboe for the U.S., HKEX for Hong Kong, and Tonghuashun for mainland China. A U.S. total shown before the daily report arrives is marked preliminary.
- In **Companies**, organize your watchlist into groups, add notes, and open a stock to see its charts, financial statements, news, and your position. Switch between candlesticks, intraday prices, and capital flows. Indicator settings let you adjust the periods, colors, and visibility of lines such as BBI and MACD.
- Ahead of a U.S. earnings release, **Earnings Radar** shows the move implied by an at-the-money options straddle alongside price changes from up to 12 earlier releases. Scan your watchlist or enter tickers, check EPS and revenue estimates, and export the results as a standalone HTML report. [Earnings Radar calculations](docs/earnings-radar.md)
- In **Portfolio**, record share counts, cost basis, and cash by market to see position weights and gains or losses. The backend saves a portfolio snapshot after each market closes and retries when a closing price is missing. [How closing snapshots work](docs/portfolio-snapshots.md)

The figures and analysis are for research. Investment decisions are yours.

## Research chat

Keep company notes and source material as Markdown in **Knowledge**. If you use the same checklist every quarter, save it as a Markdown skill with YAML front matter. **Memory** can retrieve earlier observations by keyword using SQLite FTS5. For semantic search, configure a service that supports `/embeddings` under **Config → Model**. Keyword search still works when that service is unavailable.

For a question that spans several topics, ask the assistant to delegate financial analysis, technical analysis, and a risk review. Chat streams progress as the tools run, and **Tracing** shows which calls went into the answer. Under **Config → Agent**, you can choose the available tools, change the default limit of 32 steps, or set a context budget. A budget of `0` lets the app estimate it from the model’s context window. [Subagent roles and permissions](docs/multi-agents.md)

You can add a detail while the assistant is working or queue a separate question. A run continues if you close the tab. Reopen the chat to catch up while the same backend process is running. Restarting that process ends the active run and pauses the queue. [Chat input and recovery](docs/chat-inputs.md)

### Tools and integrations

- Configure a Bocha-compatible search API key under **Config → Data Sources** to use `web_search`. Other built-in tools fetch pages, read and write workspace files, and query Longbridge quotes, news, and financial statements.
- To render charts and reports as PNGs locally, install the rendering extra with `uv sync --extra rendering`, then run `uv run playwright install chromium`. The `generate_image` and `ocr_image` tools each use a model configured under **Config → Model**. [Local rendering and image inspection](docs/local-rendering.md)
- Add a tool server under **MCP**. Remote servers support Streamable HTTP and legacy SSE. For a server that advertises OAuth, enter its URL and follow the sign-in prompt. Administrators can also configure a preinstalled local server using `stdio`.

<details>
<summary>Example MCP server configuration</summary>

The MCP page accepts a JSON object keyed by server name. Replace the example URL with your server’s endpoint.

```json
{
  "research": {
    "transport": "streamable_http",
    "url": "https://example.com/mcp"
  }
}
```

</details>

## Alerts and scheduled reports

### iPhone price alerts

You can also ask in chat, “Alert me if Tencent (700.HK) falls to HK$400.” The `price_alerts` tool lists, sets, rearms, and deletes your rules in **Companies → Price alerts**. Updating just the stop-loss price preserves the existing target.

In **Companies → Price alerts**, enter a target price, a stop-loss price, or both, in the stock’s quote currency. Keep the backend running and you can close the page. It checks regular-session trades about every 30 seconds, skips quotes older than 20 minutes, and only uses trades made since you set the alert. Each condition fires once. You can rearm it from the list. A stock can briefly cross the threshold between checks.

On iOS 16.4 or later, open the workspace over HTTPS in Safari and choose **Share → Add to Home Screen**. Open it from the Home Screen, sign in, and choose **Enable on this device** in **Price alerts**. Use **Send test notification** to check delivery.

### Scheduled reports and Telegram

Under **Tasks**, schedule a one-off report, use a fixed interval, or enter a cron expression. You can set up a Friday watchlist review and read the results at the weekend. The run history records each report and any errors.

To receive reports in Telegram, enable the channel under **Config → Channels**, enter the bot token and chat ID, then enable Telegram delivery on the task. You can attach up to 10 images using URLs Telegram can reach or paths in the task owner’s workspace, such as `charts/weekly.png`. Local attachments can be PNG or JPEG, up to 10 MB each.

<details>
<summary>Example scheduled report with a Telegram attachment</summary>

With `charts/weekly.png` already in your workspace, send this body to `POST /api/v1/scheduler/tasks` to attach it to a Friday report.

```json
{
  "name": "Weekly watchlist",
  "prompt": "Summarize this week’s news for my watchlist and link each story to its source.",
  "schedule": "0 17 * * 5",
  "notify_telegram": true,
  "telegram_photos": ["charts/weekly.png"]
}
```

To test delivery with the saved channel settings, `POST /api/v1/config/telegram/test` accepts `message` and `photos`.

</details>

## Accounts, storage, and backups

- The administrator manages users and roles. Use HTTPS for browser sign-in on a remote host, or a loopback address on your own machine. To enable two-factor authentication, open **Security**, scan the QR code with an authenticator, and confirm the six-digit code. Save the ten one-time recovery codes when they appear.
- Application and personal settings are stored in SQLite. The default database is `~/stocks-assistant/stocks-assistant.db`. Set `STOCKS_ASSISTANT_DB_PATH` before starting the backend to change its location. A fresh database can import a legacy `config.json` from the repository root once. Make subsequent changes in **Config** or through the API.
- Back up the database and the workspace, including the personal files under `workspace_dir/users/{user_id}/`. Keep a separate backup of the matching encryption key. Its default path is the database path with `.key` appended. Restore it with permissions `0600`. To keep the key on a separate volume, point `STOCKS_ASSISTANT_KEY_FILE` at the existing key file. Longbridge OAuth also uses the backend account’s `~/.longbridge/` directory to store its login.
- The shell tool (`bash`) is off by default. To run it, the user needs `tools:execute` and the backend must run as an unprivileged account. It uses the system sandbox on macOS or bubblewrap with user namespaces on Linux.

## Development

The FastAPI routes live in `app/api/`, the domain logic in `app/core/`, and the Pydantic models in `app/schemas/`. The React and TypeScript frontend lives in `frontend/src/` and builds with Vite. [Backend architecture](docs/architecture-boundaries.md) · [Frontend architecture and localization](docs/frontend-architecture.md)

Run these checks from the repository root. The backend script runs Ruff, mypy, pytest, and deployment script syntax checks. The frontend commands run the tests and production build.

```sh
bash scripts/check_backend.sh
cd frontend
npm test
npm run build
```

The browser tests use Playwright. [Browser test setup](frontend/tests/README.md)

For a Debian or Ubuntu VPS, the deploy and update scripts list their settings at the top, including `PYTHON_BIN` for selecting a Python 3.12+ interpreter. [VPS deployment](scripts/deploy_vps.sh) · [VPS updates](scripts/update_vps.sh)

### API reference

All API routes start with `/api/v1`. Use `GET /api/v1/health` for a public health check. When running from source, open the interactive docs to see request bodies and response models. [Open the API reference](http://127.0.0.1:8001/docs)

| Area | Route prefixes under `/api/v1` |
| --- | --- |
| Markets and portfolios | `/dashboard`, `/market`, `/watchlist`, `/price-alerts`, `/portfolio`, `/fundamentals`, `/news` |
| Chat and research | `/agent`, `/memory`, `/knowledge`, `/skills`, `/tracing` |
| Tools and tasks | `/tools`, `/mcp`, `/scheduler` |
| Accounts and settings | `/auth`, `/users`, `/roles`, `/config`, `/telemetry` |

## License

MIT
