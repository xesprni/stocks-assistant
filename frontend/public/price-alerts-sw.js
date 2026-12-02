/* A Web Push receipt must produce a visible notification, even with no window open. */
self.addEventListener("push", (event) => {
  let title = "Stocks Assistant";
  let options = { icon: "/app-icon.png" };
  try {
    const alert = event.data.json();
    if (alert.kind === "test") {
      options = { ...options, body: "Web Push ✓", tag: alert.tag };
    } else {
      const time = new Date(alert.quote_at * 1000).toLocaleString(self.navigator.language);
      const comparison = alert.kind === "target" ? "≥" : "≤";
      title = `${alert.symbol}  ${comparison} ${alert.price}`;
      options = { ...options, body: `${alert.triggered_price} · ${time}\nLongbridge`, tag: alert.tag };
    }
  } catch {
    // A malformed payload must still be visible on Safari.
  }
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const url = new URL("/watchlist?price-alerts=1", self.location.origin).href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      const opened = await existing.navigate(url);
      if (opened) return opened.focus();
    }
    return self.clients.openWindow(url);
  })());
});
