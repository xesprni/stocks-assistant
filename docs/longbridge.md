# Longbridge Developers Documentation

项目固定使用 Python SDK **5.6.1**，于 2026-11-30 核对。原生安装使用 `uv sync --locked` 同步后重启后端，Compose 部署需重新构建 API 与前端镜像。[PyPI 发行包](https://pypi.org/project/longbridge/5.6.1/) · [官方版本发布](https://github.com/longbridge/openapi/releases/tag/v5.6.1)

财报雷达通过 SDK 的 `HttpClient` 获取原始日历游标并遍历分页。日内分页和日期游标需要分别遍历，`count` 不能当作过滤后记录数量。期权链使用单合约列表的 `strike_price`、`direction`、`standard_attr` 配对。

财报雷达使用底层日历接口的 `symbols[]` 按所选股票查询，每批最多 10 个，同时请求 `report` 与 `financial`，与官方 CLI 保持一致。日内分页的合并结果可能重复，应依靠 offset/count 及请求上限终止，不按重复事件提前截断。SDK 5.2 的旧期权链地址返回 `404000` 时，回退到[官方 MCP 查询地址](https://github.com/longbridge/longbridge-mcp/blob/main/src/tools/quote.rs) `POST /quote/options/strikes`；其他错误保持传播，期权报价仍使用共享 QuoteContext。

Longbridge Developers provides programmatic quote trading interfaces for investors with research and development capabilities and assists them to build trading or quote strategy analysis tools based on their own investment strategies. The functions fall into the following categories:

- **Trading** - Create, amend, cancel orders, query today's/past orders and transaction details, etc.
- **Quotes** - Real-time quotes, acquisition of historical quotes, etc.
- **Portfolio** - Real-time query of the account assets, positions, funds
- **Real-time subscription** - Provides real-time quotes and push notifications for order status changes

## Interface Type

Longbridge provides diversified access methods such as HTTP / WebSockets interfaces for accessing the underlying services and SDK (Python / C++, etc.) encapsulated in the upper layer, allowing flexible choices.

## How to Enable OpenAPI

1. Log in to the [Longbridge App](https://longbridge.com/download) to complete the account opening process;

2. Log in to the [longbridge.com](https://longbridge.com) and enter the developer platform, complete the developer verification (OpenAPI permission application), and obtain a token.

## Quote Coverage

<table>
    <thead>
    <tr>
        <th>Market</th>
        <th>Symbol</th>
    </tr>
    </thead>
    <tr>
        <td width="160" rowspan="2">HK Market</td>
        <td>Securities (including equities, ETFs, Warrants, CBBCs)</td>
    </tr>
    <tr>
        <td>Hang Seng Index</td>
    </tr>
    <tr>
        <td rowspan="3">US Market</td>
        <td>Securities (including stocks, ETFs)</td>
    </tr>
    <tr>
        <td>Nasdsaq Index</td>
    </tr>
    <tr>
        <td>OPRA Options</td>
    </tr>
    <tr>
        <td rowspan="2">CN Market</td>
        <td>Securities (including stocks, ETFs)</td>
    </tr>
    <tr>
        <td>Index</td>
    </tr>
</table>

## Trading

Supported trading functions include:

| Market    | Stock and ETF | Warrant & CBBC | Options |
| --------- | ------------- | -------------- | ------- |
| HK Market | ✓             | ✓              |         |
| US Market | ✓             | ✓              | ✓       |

## Rate Limit {#rate-limit}

| Category  | Limitation                                                                                                                                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Quote API | <ul><li>One account can only create one long link and subscribe to a maximum of 500 symbols at the same time</li><li>No more than 10 calls in a 1-second interval and the number of concurrent requests should not exceed 5</li></ul> |
| Trade API | <ul><li>No more than 30 calls in a 30-second interval, and the interval between two calls should not be less than 0.02 seconds</li></ul>                                                                                              |

:::success

The [OpenAPI SDK](https://open.longbridge.com/sdk) has done effective frequency control internally:

- Quote: The methods under `QuoteContext` will be actively controlled by the SDK according to the server's rate limit. When the request is too fast, the SDK will automatically delay the request. Therefore, you do not need to implement the frequency control details separately.
- Trade: The methods under `TradeContext` are not limited by the SDK. Due to the special nature of the trading order placement scenario, this is left to the user to handle.

:::

## Pricing {#pricing}

Longbridge does not charge any additional fees for activating or using interface services. You only need to open a Longbridge Integrated A/C and get OpenAPI service permissions to use it for free. For actual transaction fees, please contact the brokerage firm where you have opened your securities account.

## Other

The OpenAPI services are provided by Longbridge and the applicable affiliates (subject to the agreement).
openapi-trade.longbridge.com


## SDK 

### 自选股公司名称搜索

「添加公司」使用 `QuoteContext.security_list(market)` 读取所选市场的证券目录，匹配长桥提供的简体中文、繁体中文及英文名称。全市场搜索覆盖 `Market.US`、`Market.HK` 和 `Market.CN`。调用时省略交易时段类别，目录按凭据和市场缓存一小时。名称命中后仅为展示结果批量获取基础资料和报价，完整股票代码可直接查询。[长桥证券目录](https://open.longbridge.com/docs/cli/market-data/security-list) · [官方 MCP 的 SDK 调用](https://github.com/longbridge/longbridge-mcp/blob/main/src/tools/quote.rs)

### 首页市场温度与个股资金流向

长桥当前温度接口支持 US、HK、CN、SG。工作台向 `GET /v1/quote/market_temperature` 传入所选市场的大写代码。SH、SZ 和 A 映射到 CN。官方 HTTP 示例中的 `updated_at` 是整数 Unix 秒。对照实测，Python SDK 5.6.1 的 `QuoteContext.market_temperature(Market.CN)` 遇到整数时间会报 `expected a string`，接收到数字字符串时才会生成 `datetime` 类型的 `timestamp`。[官方市场温度与响应示例](https://open.longbridge.com/zh-CN/docs/market/market-temperature) · [市场代码与别名](https://open.longbridge.com/zh-CN/docs/cli/market-data/market-temp)

工作台使用 SDK 的 `HttpClient` 和当前用户凭据直接读取官方接口，解析整数和数字字符串。温度、估值、情绪、描述和更新时间来自同一次发布，来源为 `longbridge`。多个市场同时请求可触发同一接口的秒级限流 `429002`。后端遇到该码会退避并错开重试，最多两次。上游请求最终失败时返回 503，官方暂无温度时返回空读数。[长桥错误码](https://open.longbridge.com/zh-CN/docs/error-codes)

首页按行情刷新间隔和标签页恢复可见事件重新读取各市场。刷新失败时，已有读数标记为「上次官方读数」，保留原发布时间，按所属市场时区显示。

打开个股详情或图表中的「资金」标签时，工作台调用 `QuoteContext.capital_flow(symbol)` 获取该证券的分钟净流入，显示盘中高低点和最后一个数据点的时间。金额以标的结算货币计，SDK 另提供 `capital_distribution(symbol)` 查询大、中、小单的流入与流出。[资金流向](https://open.longbridge.com/zh-CN/docs/quote/pull/capital-flow-intraday) · [资金分布](https://open.longbridge.com/zh-CN/docs/quote/pull/capital-distribution)

### 个股基础信息

首页个股详情、公司图表和持仓详情通过 `GET /api/v1/dashboard/symbol-metrics?symbol=700.HK` 读取选中证券的基础信息，需 `market:read` 权限。接口复用报价和证券资料缓存，并用一次 `QuoteContext.calc_indexes` 查询该证券的估值、交易活跃度和区间涨跌幅。部分数据源不可用时返回 `partial=true`，前端保留可用字段，缺失值显示为「—」。

- PE 使用滚动市盈率 `PeTtmRatio`。换手率、振幅、涨跌幅和滚动股息率 `DividendRatioTtm` 沿用长桥返回的百分数。Python SDK 静态资料的 `dividend_yield` 表示每股股息。[长桥计算指标](https://open.longbridge.com/zh-CN/docs/quote/pull/calc-index) · [证券基本信息](https://open.longbridge.com/zh-CN/docs/quote/pull/static)
- 总市值取 `TotalMarketValue`，流通市值由常规时段最新价乘以流通股本估算。价格和金额以标的报价币种展示。切换美股图表时段不改变这组基础信息的口径。
- 展开全部指标时，客户端才读取[前复权日 K](https://open.longbridge.com/zh-CN/docs/quote/pull/candlestick)。52 周区间以交易所当地报价日为截止日，统计含当天在内最近 364 个自然日的可用高低价，并纳入最新日内高低价。上市不足 52 周时只统计已有数据。

### 分时图时段

美股以盘中报价为主。长桥连接在 API Key、OAuth 和环境凭据三种入口启用夜盘。盘中价格下方只展示当前延长时段内有成交的快照，涨跌幅按该快照的 `prev_close` 计算。`active_session` 给出美东时段的起止时间，半日市盘后按长桥交易日历判定，页面在时段结束时移除该行。[官方实时报价](https://open.longbridge.com/zh-CN/docs/quote/pull/quote) · [美股时段与半日市](https://longbridge.com/hk/zh-CN/support/topics/us-trade/29gat9a)

`GET /api/v1/market/intraday` 默认查询盘中，传入 `trade_sessions=all` 可读取美股全时段。美东 20:00 开始的夜盘归入次一交易日，`trading_date` 标记该交易日。首次加载和交易日切换时，响应包含交易所时区与可用时段表。SDK 5.6.1 的分时点没有时段字段，服务据交易所时段表标记 `trade_session`，休市回看或时段表缺失时再与盘中分钟比对，以识别提前收盘。无法确认归属的样本保留为空标签。[当日交易时段](https://open.longbridge.com/zh-CN/docs/market/trade-session) · [分钟分时数据](https://open.longbridge.com/zh-CN/docs/quote/pull/intraday) · [夜盘交易日归属](https://longbridge.com/hk/zh-CN/support/topics/marketdataandtrading/Overnight20230922)

首页个股详情的「1天」和从详情打开的美股分时图使用 `window=regular_open`。横轴从最近有成交的常规开盘开始，盘中用实线，随后发生的盘后、夜盘分别用不同颜色的虚线。盘前继续显示这三段已有成交，直到下一次常规开盘有成交后切换到新的一天。该视图的 `trading_date` 是盘中所属日期，涨跌幅基准为这次盘中的昨收价。长桥今日分时换日后，以带时段标签的一分钟 K 线补齐行情。最近 1000 根已截断盘后时，按盘中所属交易日补取，交易间隔按时段折叠。公司列表按下拉框选择盘中、盘前、盘后、夜盘或全时段。[长桥分钟 K 线](https://open.longbridge.com/zh-CN/docs/quote/pull/candlestick) · [长桥历史 K 线](https://open.longbridge.com/zh-CN/docs/quote/pull/history-candlestick)

日 K 图上双击某一交易日可回看当天盘中分时。`GET /api/v1/market/intraday/history` 接收 `symbol` 和交易所当地日期 `trading_date`，用该日不复权的一分钟 K 线绘图，并按成交额和成交量累计均价。涨跌幅相对前一有成交日的不复权收盘价计算。可回看的分钟历史范围取决于标的和账户行情权限。[长桥历史 K 线](https://open.longbridge.com/zh-CN/docs/quote/pull/history-candlestick)

### 项目内容语言

本项目的基本面、资讯和市场内容接口使用当前用户的有效 `app_language`：`zh` 对应 SDK `Language.ZH_CN`，`en` 对应 `Language.EN`，优先于 `LONGBRIDGE_LANGUAGE`。在配置页保存语言后，公司资料、估值说明等由长桥提供本地化的内容会按该语言请求；原始公告、新闻等不保证有翻译版本。

内容 Context 和 Insights 结果缓存按凭据与语言隔离，切换语言后不会复用另一语言的结果。行情 `QuoteContext` 继续按凭据共享，避免语言切换建立额外的行情长连接；其公告原文和行情字段保留原有 SDK 语言行为。SDK 的环境变量及旧版 `.env` 凭据回退仍兼容，应用业务配置仍以 SQLite 为准。

- [Overview](https://open.longbridge.com/docs.md)

## Docs

- [Getting Started](https://open.longbridge.com/docs/getting-started.md)
- [llm](https://open.longbridge.com/docs/llm.md)
- [MCP](https://open.longbridge.com/docs/mcp.md)
- [Get Socket OTP (One time password)](https://open.longbridge.com/docs/socket-token-api.md)
- [API Reference](https://open.longbridge.com/docs/api.md)

## Content

- [List My Published Topics](https://open.longbridge.com/docs/content/my-topics.md)
- [Create Topic Reply](https://open.longbridge.com/docs/content/create-topic-reply.md)
- [Security News](https://open.longbridge.com/docs/content/news.md)
- [Get Community Topics by Symbol](https://open.longbridge.com/docs/content/topics.md)
- [Get Topic Detail](https://open.longbridge.com/docs/content/topic-detail.md)
- [List Topic Replies](https://open.longbridge.com/docs/content/topic-replies.md)
- [Create Topic](https://open.longbridge.com/docs/content/create-topic.md)

## Cli

- [Release Notes](https://open.longbridge.com/docs/cli/release-notes.md)
- [Installation](https://open.longbridge.com/docs/cli/install.md)
- [Longbridge CLI](https://open.longbridge.com/docs/cli/index.md)
- [tui](https://open.longbridge.com/docs/cli/tui.md)

## Orders

- [order](https://open.longbridge.com/docs/cli/orders/order.md)
- [margin-ratio](https://open.longbridge.com/docs/cli/orders/margin-ratio.md)
- [max-qty](https://open.longbridge.com/docs/cli/orders/max-qty.md)
- [exchange-rate](https://open.longbridge.com/docs/cli/orders/exchange-rate.md)

## Content

- [news](https://open.longbridge.com/docs/cli/content/news.md)
- [filing](https://open.longbridge.com/docs/cli/content/filing.md)
- [topic](https://open.longbridge.com/docs/cli/content/topic.md)

## Watchlist

- [watchlist](https://open.longbridge.com/docs/cli/watchlist/watchlist.md)
- [sharelist](https://open.longbridge.com/docs/cli/watchlist/sharelist.md)

## Derivatives

- [option](https://open.longbridge.com/docs/cli/derivatives/option.md)
- [warrant](https://open.longbridge.com/docs/cli/derivatives/warrant.md)
- [short-positions](https://open.longbridge.com/docs/cli/derivatives/short-positions.md)

## Research

- [shareholder](https://open.longbridge.com/docs/cli/research/shareholder.md)
- [insider-trades](https://open.longbridge.com/docs/cli/research/insider-trades.md)
- [investors](https://open.longbridge.com/docs/cli/research/investors.md)

## Fundamentals

- [forecast-eps](https://open.longbridge.com/docs/cli/fundamentals/forecast-eps.md)
- [executive](https://open.longbridge.com/docs/cli/fundamentals/executive.md)
- [consensus](https://open.longbridge.com/docs/cli/fundamentals/consensus.md)
- [operating](https://open.longbridge.com/docs/cli/fundamentals/operating.md)
- [invest-relation](https://open.longbridge.com/docs/cli/fundamentals/invest-relation.md)
- [industry-valuation](https://open.longbridge.com/docs/cli/fundamentals/industry-valuation.md)
- [valuation](https://open.longbridge.com/docs/cli/fundamentals/valuation.md)
- [dividend](https://open.longbridge.com/docs/cli/fundamentals/dividend.md)
- [finance-calendar](https://open.longbridge.com/docs/cli/fundamentals/finance-calendar.md)
- [financial-report](https://open.longbridge.com/docs/cli/fundamentals/financial-report.md)
- [company](https://open.longbridge.com/docs/cli/fundamentals/company.md)
- [institution-rating](https://open.longbridge.com/docs/cli/fundamentals/institution-rating.md)
- [corp-action](https://open.longbridge.com/docs/cli/fundamentals/corp-action.md)

## Market-data

- [brokers](https://open.longbridge.com/docs/cli/market-data/brokers.md)
- [subscriptions](https://open.longbridge.com/docs/cli/market-data/subscriptions.md)
- [market-temp](https://open.longbridge.com/docs/cli/market-data/market-temp.md)
- [calc-index](https://open.longbridge.com/docs/cli/market-data/calc-index.md)
- [kline](https://open.longbridge.com/docs/cli/market-data/kline.md)
- [broker-holding](https://open.longbridge.com/docs/cli/market-data/broker-holding.md)
- [quote](https://open.longbridge.com/docs/cli/market-data/quote.md)
- [intraday](https://open.longbridge.com/docs/cli/market-data/intraday.md)
- [anomaly](https://open.longbridge.com/docs/cli/market-data/anomaly.md)
- [trading](https://open.longbridge.com/docs/cli/market-data/trading.md)
- [capital](https://open.longbridge.com/docs/cli/market-data/capital.md)
- [trades](https://open.longbridge.com/docs/cli/market-data/trades.md)
- [security-list](https://open.longbridge.com/docs/cli/market-data/security-list.md)
- [market-status](https://open.longbridge.com/docs/cli/market-data/market-status.md)
- [ah-premium](https://open.longbridge.com/docs/cli/market-data/ah-premium.md)
- [participants](https://open.longbridge.com/docs/cli/market-data/participants.md)
- [depth](https://open.longbridge.com/docs/cli/market-data/depth.md)
- [trade-stats](https://open.longbridge.com/docs/cli/market-data/trade-stats.md)
- [static](https://open.longbridge.com/docs/cli/market-data/static.md)
- [constituent](https://open.longbridge.com/docs/cli/market-data/constituent.md)

## Account

- [fund-positions](https://open.longbridge.com/docs/cli/account/fund-positions.md)
- [profit-analysis](https://open.longbridge.com/docs/cli/account/profit-analysis.md)
- [portfolio](https://open.longbridge.com/docs/cli/account/portfolio.md)
- [cash-flow](https://open.longbridge.com/docs/cli/account/cash-flow.md)
- [dca](https://open.longbridge.com/docs/cli/account/dca.md)
- [assets](https://open.longbridge.com/docs/cli/account/assets.md)
- [positions](https://open.longbridge.com/docs/cli/account/positions.md)
- [alert](https://open.longbridge.com/docs/cli/account/alert.md)
- [fund-holder](https://open.longbridge.com/docs/cli/account/fund-holder.md)
- [statement](https://open.longbridge.com/docs/cli/account/statement.md)

## Qa

- [General](https://open.longbridge.com/docs/qa/general.md)
- [Trade](https://open.longbridge.com/docs/qa/trade.md)
- [Quote Releated](https://open.longbridge.com/docs/qa/broker.md)

## Socket

- [Data Commands](https://open.longbridge.com/docs/socket/biz-command.md)
- [Subscribe Real-Time Market Data](https://open.longbridge.com/docs/socket/subscribe_quote.md)
- [Access differences between WebSocket and TCP](https://open.longbridge.com/docs/socket/diff_ws_tcp.md)
- [Control commands](https://open.longbridge.com/docs/socket/control-command.md)
- [Endpoints](https://open.longbridge.com/docs/socket/hosts.md)
- [Subscribe Real-Time Trading Data](https://open.longbridge.com/docs/socket/subscribe_trade.md)

## Protocol

- [Parse Response Packet](https://open.longbridge.com/docs/socket/protocol/response.md)
- [Parse Push Packet](https://open.longbridge.com/docs/socket/protocol/push.md)
- [Communication Model](https://open.longbridge.com/docs/socket/protocol/connect.md)
- [Protocol Overview](https://open.longbridge.com/docs/socket/protocol/overview.md)
- [Parse Header of Packet](https://open.longbridge.com/docs/socket/protocol/header.md)
- [Parse Handshake](https://open.longbridge.com/docs/socket/protocol/handshake.md)
- [Parse Request Packet](https://open.longbridge.com/docs/socket/protocol/request.md)

## Quote

- [Definition](https://open.longbridge.com/docs/quote/objects.md)
- [Overview](https://open.longbridge.com/docs/quote/overview.md)

## Push

- [Push Real-time Quote](https://open.longbridge.com/docs/quote/push/quote.md)
- [Push Real-time Trades](https://open.longbridge.com/docs/quote/push/trade.md)
- [Push Real-time Brokers](https://open.longbridge.com/docs/quote/push/broker.md)
- [Push Real-time Depth](https://open.longbridge.com/docs/quote/push/depth.md)

## Pull

- [Security Brokers](https://open.longbridge.com/docs/quote/pull/brokers.md)
- [Option Chain Expiry Date List](https://open.longbridge.com/docs/quote/pull/optionchain-date.md)
- [Security History Candlesticks](https://open.longbridge.com/docs/quote/pull/history-candlestick.md)
- [Calculate Indexes Of Securities](https://open.longbridge.com/docs/quote/pull/calc-index.md)
- [Security Candlesticks](https://open.longbridge.com/docs/quote/pull/candlestick.md)
- [Warrant Issuer IDs](https://open.longbridge.com/docs/quote/pull/issuer.md)
- [Security Filings](https://open.longbridge.com/docs/quote/pull/filings.md)
- [Real-time Quotes Of Securities](https://open.longbridge.com/docs/quote/pull/quote.md)
- [Security Intraday](https://open.longbridge.com/docs/quote/pull/intraday.md)
- [Security Capital Distribution](https://open.longbridge.com/docs/quote/pull/capital-distribution.md)
- [Historical Market Temperature](https://open.longbridge.com/docs/quote/pull/history_market_temperature.md)
- [Option Chain By Date](https://open.longbridge.com/docs/quote/pull/optionchain-date-strike.md)
- [Security Capital Flow Intraday](https://open.longbridge.com/docs/quote/pull/capital-flow-intraday.md)
- [Real-time Quotes of Option](https://open.longbridge.com/docs/quote/pull/option-quote.md)
- [Market Trading Days](https://open.longbridge.com/docs/quote/pull/trade-day.md)
- [Security Trades](https://open.longbridge.com/docs/quote/pull/trade.md)
- [Security Depth](https://open.longbridge.com/docs/quote/pull/depth.md)
- [Trading Session of The Day](https://open.longbridge.com/zh-CN/docs/market/trade-session)
- [Broker IDs](https://open.longbridge.com/docs/quote/pull/broker-ids.md)
- [Real-time Quotes of Warrant](https://open.longbridge.com/docs/quote/pull/warrant-quote.md)
- [Basic Information of Securities](https://open.longbridge.com/docs/quote/pull/static.md)
- [Current Market Temperature](https://open.longbridge.com/docs/quote/pull/market_temperature.md)
- [Warrant Filter](https://open.longbridge.com/docs/quote/pull/warrant-filter.md)

## Individual

- [Watchlist Group](https://open.longbridge.com/docs/quote/individual/watchlist_groups.md)
- [Create Watchlist Group](https://open.longbridge.com/docs/quote/individual/watchlist_create_group.md)
- [Delete Watchlist Group](https://open.longbridge.com/docs/quote/individual/watchlist_delete_group.md)
- [Update Watchlist Group](https://open.longbridge.com/docs/quote/individual/watchlist_update_group.md)

## Subscribe

- [Subscribe Quote](https://open.longbridge.com/docs/quote/subscribe/subscribe.md)
- [Unsubscribe Quote](https://open.longbridge.com/docs/quote/subscribe/unsubscribe.md)
- [Subscription Information](https://open.longbridge.com/docs/quote/subscribe/subscription.md)

## Security

- [Retrieve the List of Securities](https://open.longbridge.com/docs/quote/security/security_list.md)

## Trade

- [Definition](https://open.longbridge.com/docs/trade/trade-definition.md)
- [Trade Push](https://open.longbridge.com/docs/trade/trade-push.md)
- [Overview](https://open.longbridge.com/docs/trade/trade-overview.md)

## Execution

- [Get Today Executions](https://open.longbridge.com/docs/trade/execution/today_executions.md)
- [Get History Executions](https://open.longbridge.com/docs/trade/execution/history_executions.md)

## Order

- [Get History Order](https://open.longbridge.com/docs/trade/order/history_orders.md)
- [Withdraw Order](https://open.longbridge.com/docs/trade/order/withdraw.md)
- [Order Details](https://open.longbridge.com/docs/trade/order/order_detail.md)
- [Replace Order](https://open.longbridge.com/docs/trade/order/replace.md)
- [Submit Order](https://open.longbridge.com/docs/trade/order/submit.md)
- [Estimate Maximum Purchase Quantity](https://open.longbridge.com/docs/trade/order/estimate_available_buy_limit.md)
- [Get Today Order](https://open.longbridge.com/docs/trade/order/today_orders.md)

## Asset

- [Get Stock Positions](https://open.longbridge.com/docs/trade/asset/stock.md)
- [Get Cash Flow](https://open.longbridge.com/docs/trade/asset/cashflow.md)
- [Get Fund Positions](https://open.longbridge.com/docs/trade/asset/fund.md)
- [Get Account Assets](https://open.longbridge.com/docs/trade/asset/account.md)
- [Get Margin Ratio](https://open.longbridge.com/docs/trade/asset/margin_ratio.md)

## Skill

- [Skill](https://open.longbridge.com/skill/index.md)

## Install

- [Skill Installation Guide](https://open.longbridge.com/skill/install/index.md)

## Stocks Assistant OAuth 2.0 接入

配置页的长桥连接支持 `API Key` 和 `OAuth 2.0` 两种方式。默认保持原有 API Key
行为；选择 OAuth 后点击授权，应用按系统/个人配置作用域动态注册独立客户端，
完成授权后通过 SDK `OAuthBuilder(...).build_async()` 恢复凭据，再用 `Config.from_oauth()`
接入已有行情、财报、新闻、自选股等 service。无需手工填写 client_id，也不会复用
其他用户或其他应用的 SDK 授权。管理员连接保存在系统配置，普通用户连接仅覆盖
其个人配置；已有个人 API Key 配置仍使用原认证方式。

- 启动、查询、断开分别通过 `POST /api/v1/config/longbridge/oauth/start`、`GET /api/v1/config/longbridge/oauth/status`、`DELETE /api/v1/config/longbridge/oauth/disconnect`。三者均要求登录及 `config:read`，系统配置写入还需管理员权限。
- 通过 HTTPS 域名或 localhost、127.0.0.1、[::1] 打开工作台时，注册、授权和换取 Token 都使用当前工作台的 `/callback`。例如访问 `https://stocks.example.com/dashboard` 会回到 `https://stocks.example.com/callback`。反向代理应保留浏览器请求的 `Host`（含非默认端口），并将 `/callback` 转给前端。回调页立即清除地址栏参数，通过 `POST /api/v1/config/longbridge/oauth/callback` 交回一次性授权码和 state。后端使用本次会话的 PKCE S256 verifier 换取 Token，并在保存前再次验证发起者权限。
- 使用远程明文 HTTP 或没有浏览器源的 API 客户端时，SDK 原生回调监听后端的 IPv4 回环地址。原生宿主机部署可在授权页显示端口后使用
  `ssh -N -L <回调端口>:127.0.0.1:<回调端口> user@server`，保持转发后再打开授权
  链接；两端端口需相同，且应在授权超时前完成。
- SDK 自动刷新并将 Token 缓存在
  `~/.longbridge/openapi/tokens/<应用独立注册的 client_id>`。Python SDK 未开放
  自定义 TokenStorage，这是应用 SQLite 加密配置以外的 **SDK 文件缓存例外**。
  应用创建目录为 `0700`、Token 文件为 `0600`，验证客户端绑定并拒绝符号链接；
  SDK 覆写刷新时保留权限。SQLite 仅保存认证方式和客户端 ID，不保存 Token。
  容器部署需要持久化运行用户的 `~/.longbridge` 和工作台数据目录。重启后按配置中的 ID 恢复该缓存；失效且无法刷新时，普通行情请求不会隐式
  发起浏览器授权，而会提示回配置页重新连接。
- 断开会清理本地凭据和运行缓存，并保持 OAuth 模式未连接状态；原 API Key 值
  保留，可手工切回。此操作不等同于长桥服务端撤销授权，如需撤销，应在长桥账户
  中管理应用授权。
  取消仍在等待的授权仅清理本次尝试，保留之前有效的 API Key / OAuth 连接。
- 两种流程均限时 5 分钟。取消原生授权时，应用向本次 SDK 监听器提交带原 state 的拒绝回调，以释放监听端口。

依据见[官方认证文档](https://open.longbridge.com/zh-CN/docs/getting-started#认证方式)、[SDK 授权流程](https://github.com/longbridge/openapi/blob/v5.6.1/rust/crates/oauth/src/client.rs)、[Token 缓存格式](https://github.com/longbridge/openapi/blob/v5.6.1/rust/crates/oauth/src/token.rs)和[本机回调](https://github.com/longbridge/openapi/blob/v5.6.1/rust/crates/oauth/src/callback.rs)。
