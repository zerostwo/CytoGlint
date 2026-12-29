import { test } from "node:test";
import assert from "node:assert/strict";
import policy from "./policy.cjs";

test("only the local static workbench is exposed through the internal protocol", () => {
  for (const path of ["favicon.svg", "connect.html", "assets/a-bC_9.js", "assets/a-X1.css", "assets/engine.worker-a_9.js",
    "wasm/1234567890ab/flow_core_bg.wasm", "wasm/1234567890ab/flow_core.js"])
    assert.equal(policy.resource(policy.local + "/" + path + "?v=123"), path);
  assert.equal(policy.resource(policy.local + "/#new-experiment=test"), "index.html");
  for (const path of ["/../main.cjs", "/assets/%2Fetc.js", "/%2e%2e/main.cjs",
    "/assets/other.css.map", "/LICENSE", "/package.json", "/wasm/x/flow_core.js"])
    assert.equal(policy.resource(policy.local + path), undefined);
  assert.equal(policy.resource("cytoglint://other/"), undefined);
});

test("connections require a trusted transport or loopback and stay on one origin", () => {
  for (const url of ["https://example.org", "http://127.0.0.1:9118", "http://[::1]:9118", "http://localhost"])
    assert.equal(policy.serverOrigin(url + "/"), url);
  for (const url of ["http://example.org", "http://localhost.example.org", "file:///etc", "javascript:alert(1)",
    "https://name:password@example.org", "https://example.org/api", "https://example.org/?token=value"])
    assert.throws(() => policy.serverOrigin(url));
  const origin = "https://example.org";
  assert.ok(policy.allowed(origin + "/?ncf=example", origin));
  for (const url of [origin + ".tld/", origin + ":4333/", "https://other@example.org", policy.local, "file:///a", "invalid"])
    assert.equal(policy.allowed(url, origin), false);
});
