"use strict";

const local = "cytoglint://app";

// Never accept userinfo, a subpath, or cleartext to a network address.
function serverOrigin(value) {
  const u = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  if (u.username || u.password || u.pathname !== "/" || u.search || u.hash ||
      !(u.protocol === "https:" || (loopback && u.protocol === "http:")))
    throw new Error("Invalid server address");
  return u.origin;
}

function allowed(url, origin) {
  try {
    const u = new URL(url);
    return !u.username && !u.password && u.protocol + "//" + u.host === origin;
  } catch {
    return false;
  }
}

// No filesystem path is derived from a URL until the complete name matches.
function resource(url) {
  if (!allowed(url, local)) return;
  const p = new URL(url).pathname;
  if (p === "/" || p === "/index.html") return "index.html";
  if (p === "/connect.html" || p === "/favicon.svg" ||
      /^\/assets\/[\w-]+(?:\.worker)?-[\w-]+\.(?:css|js)$/.test(p) ||
      /^\/wasm\/[0-9a-f]{12}\/flow_core(?:\.js|_bg\.wasm)$/.test(p))
    return p.slice(1);
}

module.exports = { local, serverOrigin, allowed, resource };
