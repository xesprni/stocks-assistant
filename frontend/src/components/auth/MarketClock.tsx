import { memo, useEffect, useState } from "react";
import { Glass } from "glisse";

import { BrandMark } from "@/components/shell/BrandMark";
import { useI18n } from "@/i18n/react";

const cities = [
  { key: "hongKong", timeZone: "Asia/Hong_Kong" },
  { key: "newYork", timeZone: "America/New_York" },
] as const;

export const MarketClock = memo(function MarketClock() {
  const { date, locale, messages } = useI18n();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(tick, 60_000 - current.getTime() % 60_000);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  const readings = cities.map(({ key, timeZone }) => {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23", numberingSystem: "latn",
    }).formatToParts(now);
    const hours = Number(parts.find((part) => part.type === "hour")?.value);
    const minutes = Number(parts.find((part) => part.type === "minute")?.value);
    return {
      key, clock: parts.map((part) => part.value).join(""), angle: (hours + minutes / 60) * 15,
      day: date(now, { timeZone, month: "short", day: "numeric", weekday: "short" }),
    };
  });

  return (
    <aside aria-label={messages.auth.marketClock} className="market-clock" data-theme="dark">
      <div aria-hidden="true" className="clock-grid" data-glisse-backdrop="" />
      <div className="clock-brand"><BrandMark />Stocks Assistant</div>
      <Glass aria-hidden="true" className="clock-face">
        <div className="clock-reticle" />
        <div className="clock-ticks" />
        <span className="clock-hour clock-hour-north">00</span>
        <span className="clock-hour clock-hour-east">06</span>
        <span className="clock-hour clock-hour-south">12</span>
        <span className="clock-hour clock-hour-west">18</span>
        <span className="clock-unit">24 h</span>
        {readings.map(({ key, angle }) => (
          <span className="clock-hand" data-city={key} key={key} style={{ transform: `rotate(${angle}deg)` }} />
        ))}
        <span className="clock-pin" />
      </Glass>
      <dl className="clock-readings">
        {readings.map(({ key, clock, day }) => (
          <div data-city={key} key={key}>
            <dt>{messages.auth[key]}</dt>
            <dd><time dateTime={now.toISOString()}>{clock}</time><span>{day}</span></dd>
          </div>
        ))}
      </dl>
    </aside>
  );
});
