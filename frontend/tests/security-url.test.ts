import assert from "node:assert/strict";
import { test } from "node:test";
import { publicHttpUrl, safeHexColor, safeImageDataUrl, validateOAuthUrl } from "../src/lib/url";

test("validateOAuthUrl blocks javascript:, data:, embedded credentials, and non-local http", () => {
  assert.equal(validateOAuthUrl("https://oauth.example.com/authorize?state=1"), "https://oauth.example.com/authorize?state=1");
  assert.equal(validateOAuthUrl("http://127.0.0.1:8080/oauth"), "http://127.0.0.1:8080/oauth");
  assert.equal(validateOAuthUrl("http://localhost:3000/auth"), "http://localhost:3000/auth");

  for (const bad of [
    "",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://evil.example.com/auth",
    "https://user:pass@oauth.example.com/auth",
    "file:///etc/passwd",
  ]) {
    assert.throws(() => validateOAuthUrl(bad), bad);
  }
});

test("publicHttpUrl, safeImageDataUrl, and safeHexColor reject unsafe schemes and values", () => {
  assert.equal(publicHttpUrl("https://example.com/news"), "https://example.com/news");
  assert.equal(publicHttpUrl("javascript:alert(1)"), undefined);
  assert.equal(publicHttpUrl("https://user:secret@example.com/news"), undefined);

  assert.equal(
    safeImageDataUrl("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo=",
  );
  assert.equal(safeImageDataUrl("data:image/svg+xml;base64,PHN2Zz4="), undefined);
  assert.equal(safeImageDataUrl("javascript:alert(1)"), undefined);

  assert.equal(safeHexColor("#22c55e"), "#22c55e");
  assert.equal(safeHexColor("#fff"), "#fff");
  assert.equal(safeHexColor("red; background-image: url(evil)"), undefined);
});
