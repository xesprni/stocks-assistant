---
name: Stocks Assistant
description: 适用于浅深外观的股票投研工作台。行情使用连续的行列、等宽数字和细线刻度。
colors:
  primary: "hsl(216 64% 41%)"
  background: "hsl(207 20% 97%)"
  foreground: "hsl(210 37% 16%)"
  muted-foreground: "hsl(209 15% 39%)"
  border: "hsl(209 22% 84%)"
  input: "hsl(209 18% 74%)"
  card: "hsl(0 0% 100%)"
  muted: "hsl(208 23% 91%)"
  gain: "#007a63"
  loss: "#d70015"
  instrument-ink: "#17354c"
  destructive: "hsl(354 100% 42%)"
typography:
  headline:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Arial, sans-serif'
    fontSize: "clamp(1.32rem, 1.9vw, 1.65rem)"
    fontWeight: 600
    lineHeight: 1.24
    letterSpacing: "-0.035em"
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Arial, sans-serif'
    fontSize: "1.08rem"
    fontWeight: 650
    letterSpacing: "-0.02em"
  quote:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Arial, sans-serif'
    fontSize: "clamp(1.35rem, 1.8vw, 1.75rem)"
    fontWeight: 550
    lineHeight: 1.2
    letterSpacing: "-0.035em"
  body:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Arial, sans-serif'
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "1.25rem"
  label:
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Helvetica Neue", Arial, sans-serif'
    fontSize: "0.75rem"
    lineHeight: "1rem"
rounded:
  flat: "0px"
  control: "0.625rem"
  pill: "9999px"
spacing:
  "1": "0.25rem"
  "2": "0.5rem"
  "3": "0.75rem"
  "4": "1rem"
  column-gap: "1.2rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    rounded: "{rounded.control}"
    padding: "0.5rem 0.875rem"
  button-outline:
    textColor: "{colors.foreground}"
    rounded: "{rounded.control}"
    padding: "0.5rem 0.875rem"
  button-ghost:
    textColor: "{colors.primary}"
    rounded: "{rounded.control}"
    padding: "0.375rem 0.35rem"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    rounded: "{rounded.control}"
    padding: "0.5rem 0.875rem"
  button-link:
    textColor: "{colors.primary}"
    padding: "0.25rem 0"
  input-auth:
    textColor: "{colors.foreground}"
    rounded: "{rounded.control}"
    padding: "0.5rem 0.75rem"
  nav-primary:
    textColor: "{colors.muted-foreground}"
    padding: "0 0.45rem"
  filter-market:
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.pill}"
    padding: "0.25rem 0.5rem"
  index-quote:
    textColor: "{colors.foreground}"
    typography: "{typography.quote}"
    rounded: "{rounded.flat}"
  quote-row:
    textColor: "{colors.foreground}"
    rounded: "{rounded.flat}"
---

# Design System: Stocks Assistant

## Overview

**行情看板**

工作台把相邻的行情排在同一片冷灰底上。视线从指数名称落到点位和涨跌幅，再沿行列比较其他标的。来源、更新时间和币种紧贴对应读数。

首页用标题、留白和细线划分区域。登录页把同一套刻度用于香港与纽约的双时区表盘，两个城市的数字时间和日期各自对齐。

- 报价按列对齐，涨跌保留符号或方向图标。
- 主题色标记可操作状态，分隔线标明阅读顺序。

## Colors

浅色外观以冷灰铺底，蓝灰文字承载名称和读数，辅助灰用于代码、时间和来源。白色用于输入与选中控件。深色外观以纯黑（`#000000`）铺底，卡片与浮层用逐级提亮的中性灰区分，文字和行情色采用较亮的色值。

导航和焦点读取账号主题色。涨跌文字与图表读取用户的行情配色。默认使用绿涨红跌，红涨绿跌设置会同时对调文字和图表颜色。平盘用辅助灰。表盘中的薄荷色与杏色分别指向香港与纽约，并与城市名称配对。

## Typography

使用系统界面字体，拉丁文字优先匹配 SF Pro，中文由系统补字。市场概览和区块标题分别使用 `headline` 和 `title`。指数点位使用较大的 `quote` 和中等字重，报价、盈亏与时间开启等宽数字。代码和来源降一级，单位紧邻数字。

## Layout

首页先横排已配置的指数，再排列自选行情、市场温度、持仓和对话。自选行情按自选股顺序纵向展示全部标的，行情刷新保持行序。宽度达到 1280px 时，自选居左，温度与持仓共用中栏，对话居右。宽度达到 1920px 时，自选栏最多占 25%，且不超过 28rem。宽度在 800–1279px 时显示两个数据栏，对话收到底部入口。更窄时顺排为单栏，点选股票后在同一区域展开详情并提供返回。指数可横滑或用翻页按钮浏览。

桌面常用导航从 1120px 开始横排。登录区最大宽度为 65rem，由表盘与表单平分。宽度小于 720px 时，表单放在城市时间下方，省去模拟表盘。矮屏还会收起时间读数，为输入留出空间。

## Elevation & Depth

同一组可比较的数据共用底色，相邻区块之间只画一道分隔线。首页的结构线为 1px。当前导航以下沿短线定位，选中报价行用一条窄色线和浅色底标记。分段切换使用低矮的胶囊形底轨，选中项用同主题的浅色填充和文字标记。弹层使用较深的阴影，与底层数据拉开距离。

## Shapes

指数和列表直接排在直角区域内。按钮和输入框采用 0.625rem 圆角，聊天输入区略大。市场筛选、数量标签和手机底部提问入口使用胶囊形。整圆用于时钟表盘与图标按钮。

## Components

- **报价和刻度**　在指数名称与代码下依次排列点位、涨跌幅、涨跌额及日内区间。高低值有效时才绘制区间与当前位置。市场温度使用另一套 0–100 刻度，分数与状态文字一同显示。
- **自选行和筛选**　左侧放代码、公司名和成交信息，右侧对齐现价和带方向图标的涨跌幅，行情图标另设入口。分段开关切换排序，市场筛选可再次点选以清除。
- **导航和操作**　常用页面用文字和选中下划线标记，其余页面收在应用菜单。主操作填充主题色，区块跳转使用轻量文字配箭头。键盘操作保留可见焦点，减少动态效果时，分段选中指示停止滑动。
- **登录**　输入标签置于框上方，桌面和手机的输入与提交控件最小高度均为 2.9rem。禁用提交时使用灰底和辅助灰文字。城市图例用线段颜色对应表盘指针。

## Do's and Don'ts

### Do

- 让同组标的共享数字列、标题基线和高低值刻度。
- 把报价来源与更新时间放在对应区块的标题下，金额旁保留币种。
- 保留键盘焦点。关闭个股详情时，将焦点还给刚才选中的报价行。

### Don't

- 避免给首页的每个指数、报价行或持仓市场重复加圆角外框和阴影。
- 避免硬编码红涨绿跌，也避免用涨跌色表示导航选中状态。
