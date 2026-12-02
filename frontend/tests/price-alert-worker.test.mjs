import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

import { applicationServerKey } from "../src/lib/price-alert-device.ts";

function worker(windows = []) {
  const handlers = new Map(), notifications = [], opened = [];
  const self = {
    navigator: { language: "zh-HK" },
    location: { origin: "https://stocks.example" },
    clients: { matchAll: async () => windows, openWindow: async url => opened.push(url) },
    addEventListener: (name, fn) => handlers.set(name, fn),
    registration: { showNotification: async (title, options) => notifications.push({ title, ...options }) },
  };
  vm.runInNewContext(readFileSync(new URL("../public/price-alerts-sw.js", import.meta.url), "utf8"), { self, URL });
  return {
    notifications, opened,
    fire(name, event) {
      let handled;
      handlers.get(name)({ ...event, waitUntil: (work) => { handled = work; } });
      assert.ok(handled);
      return handled;
    },
  };
}

test("VAPID subscription key uses unpadded URL-safe base64", () => {
  const raw = Buffer.from([4, ...Array(64).fill(255)]);
  assert.deepEqual(Buffer.from(applicationServerKey(raw.toString("base64url"))), raw);
});

test("a price push displays its quote, timestamp, source and stable per-delivery tag", async () => {
  const sw = worker();
  const quote = { symbol: "700.HK", kind: "stop_loss", price: "600", triggered_price: "599.50", quote_at: 1796130000, tag: "price-22" };
  await sw.fire("push", { data: { json: () => quote } });
  assert.equal(sw.notifications[0].title, "700.HK  ≤ 600");
  assert.match(sw.notifications[0].body, /599\.50/);
  assert.match(sw.notifications[0].body, /Longbridge/);
  assert.equal(sw.notifications[0].tag, "price-22");
  await sw.fire("push", { data: { json: () => ({ kind: "test", tag: "price-test" }) } });
  assert.match(sw.notifications[1].body, /Web Push/);
  await sw.fire("push", { data: null });
  assert.equal(sw.notifications[2].title, "Stocks Assistant");
});

test("tapping the notification opens the alerts drawer with the workspace closed or open", async () => {
  const url = "https://stocks.example/watchlist?price-alerts=1";
  const cold = worker();
  let closed = 0, focused = 0;
  const event = { notification: { close: () => closed++ } };
  await cold.fire("notificationclick", event);
  assert.deepEqual(cold.opened, [url]);
  const warm = worker([{ url: "https://stocks.example/dashboard", navigate: async target => {
    assert.equal(target, url);
    return { focus: async () => focused++ };
  } }]);
  await warm.fire("notificationclick", event);
  assert.equal(closed, 2);
  assert.equal(focused, 1);
  assert.deepEqual(warm.opened, []);
});
