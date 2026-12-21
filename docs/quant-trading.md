# AI 量化研究与 IBKR 交易

Stocks Assistant 提供一个可解释的量化研究模块。模型使用 Longbridge 历史 K 线的收盘价和成交量，组合短期/长期均线、动量、均值回归和波动率特征，输出 buy、hold 或 sell 信号，并提供历史回测结果。模型版本由 `QUANT_MODEL_VERSION` 标记，回测过程只使用当前及此前的 K 线，避免把未来数据带入特征。

该模型是研究基线，回测结果不代表未来收益，也没有经过用户账户、交易成本、滑点和完整成交约束的验证。系统不会把模型输出表述成收益保证或个性化投资建议。

当前版本没有声称完成神经网络训练或证明模型有效。它先提供可复现的因子组合、历史回测和风险边界，为后续接入经过审计的训练数据、走样本外验证和模型版本管理保留接口。

## 开关和风控

- `quant_enabled` 控制量化研究，默认关闭。
- `quant_auto_trading_enabled` 控制自动交易能力，默认关闭，且必须先启用量化研究。
- `ibkr_enabled` 控制 IBKR 通道，默认关闭。
- `ibkr_paper_trading` 默认开启，建议先连接 IBKR paper TWS 或 IB Gateway。
- `quant_max_position_pct` 限制单笔订单相对于策略初始资金的名义金额。
- `quant_max_daily_loss_pct` 保存单日亏损阈值配置。当前订单接口会校验阈值为正，账户级盈亏监控应在接入实际账户数据后再作为自动停机依据。

设置页不会回显 IBKR 账户编号，空白输入会保留已保存的掩码值。订单还必须具备 `confirm=true` 和 `limit_price`，并通过权限、开关和仓位限额检查。每次成功提交都会写入审计记录。

## IBKR 连接

项目依赖 `ib_insync`，需要先启动本机 TWS 或 IB Gateway，并在 API 设置中允许本机连接。paper TWS 常用端口是 7497，实盘 TWS 常用端口是 7496，具体以本地配置为准。不要把 TWS API 暴露到公网。

## API

- `GET /api/v1/quant/status` 查看开关、连接参数和风险门禁。
- `GET /api/v1/quant/signal?symbol=AAPL.US&period=1D&count=250` 计算历史信号。
- `POST /api/v1/quant/backtest` 执行历史回测。
- `POST /api/v1/quant/orders` 提交经确认的 IBKR 订单。
- Agent 工具 `quant` 支持 signal、backtest 和 order。order 仍需要 `confirm=true`，并受同一套设置和风控检查保护。

交易接口要求 `quant:trade` 权限。配置页中的自动交易开关只允许交易流程继续，不会替代订单确认和风险检查。
当前服务不会在启动后自行扫描自选股并下单，订单需要通过 API 或经过审计的外部调度显式触发。

订单请求示例

```json
{
  "symbol": "AAPL.US",
  "action": "buy",
  "quantity": 1,
  "limit_price": 200,
  "confirm": true
}
```
