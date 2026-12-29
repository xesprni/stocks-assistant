import assert from "node:assert/strict";
import { test } from "node:test";
import { indexBreadth, intradayRangePosition } from "../src/components/dashboard/model";
import { DASHBOARD_WATCHLIST_PATH, isDashboardWatchlistPath, pageFromPath } from "../src/lib/routes";

test("index breadth counts unchanged quotes and excludes unavailable moves", () => {
  assert.deepEqual(indexBreadth([
    { change_rate: "+1.20%", change_value: "4" },
    { change_rate: null, change_value: "-2" },
    { change_rate: "0.00%", change_value: null },
    { change_rate: null, change_value: null },
    { change_rate: "—", change_value: null },
  ]), { up: 1, flat: 1, down: 1 });
});

test("the intraday marker uses only a complete range containing the last price", () => {
  const quote = { low: "1,000", high: "1,100", last_done: "1,025" };
  assert.equal(intradayRangePosition(quote), 25);
  assert.equal(intradayRangePosition({ ...quote, last_done: quote.high }), 100);
  assert.equal(intradayRangePosition({ ...quote, last_done: quote.low }), 0);
  for (const invalid of [{ high: null }, { low: "N/A" }, { high: quote.low }, { last_done: "990" }]) {
    assert.equal(intradayRangePosition({ ...quote, ...invalid }), null);
  }
});

test("dashboard full watchlist subroute stays under overview permissions and matches trailing slashes", () => {
  assert.equal(DASHBOARD_WATCHLIST_PATH, "/dashboard/watchlist");
  assert.equal(pageFromPath("/dashboard/watchlist"), "overview");
  assert.equal(pageFromPath("/dashboard/watchlist/"), "overview");
  assert.equal(isDashboardWatchlistPath("/dashboard/watchlist"), true);
  assert.equal(isDashboardWatchlistPath("/dashboard/watchlist/"), true);
  assert.equal(isDashboardWatchlistPath("/dashboard"), false);
  assert.equal(isDashboardWatchlistPath("/watchlist"), false);
});
