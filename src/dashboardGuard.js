import { NextResponse } from "next/server";
import { getSettings, validateApiKey } from "@/lib/localDb";
import { getApiKeyPolicy } from "@/lib/db/repos/apiKeysRepo.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  handleGuardSession,
} from "@/mine/auth/rememberMe";
import { hasTrustedPeerHeaders } from "@/lib/auth/trustedPeer";

const CLI_TOKEN_HEADER = "x-9r-cli-token";
const CLI_TOKEN_SALT = "9r-cli-auth";

let cachedCliToken = null;
async function getCliToken() {
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return cachedCliToken;
}

async function hasValidCliToken(request) {
  const token = request.headers.get(CLI_TOKEN_HEADER);
  if (!token) return false;
  return token === await getCliToken();
}

// Public API paths — no auth required (LLM API has its own key auth inside handler).
const PUBLIC_API_PATHS = [
  "/api/health",
  "/api/init",
  "/api/locale",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/status",
  "/api/version",
  "/api/settings/require-login",
];

// Public top-level prefixes (LLM API endpoints with their own API key auth).
// Keep root-level rewrites here too: middleware runs before Next.js rewrites.
const PUBLIC_PREFIXES = ["/v1", "/v1beta", "/api/v1", "/api/v1beta", "/codex", "/responses"];

// Always require JWT token regardless of requireLogin setting
const ALWAYS_PROTECTED = [
  "/api/shutdown",
  "/api/settings/database",
  "/api/version/shutdown",
  "/api/version/update",
];

// Require auth, but allow through if requireLogin is disabled
const PROTECTED_API_PATHS = [
  "/api/settings",
  "/api/keys",
  "/api/providers",
  "/api/proxy-pools",
  "/api/combos",
  "/api/models",
  "/api/usage",
  "/api/oauth",
  "/api/cloud",
  "/api/media-providers",
  "/api/pricing",
  "/api/tags",
  "/api/mcp",
  "/api/translator",
  "/api/tunnel",
];

// Routes that spawn child processes or read host secrets — restrict to localhost.
const LOCAL_ONLY_PATHS = [
  "/api/mcp/",
  "/api/tunnel/enable",
  "/api/tunnel/disable",
  "/api/auth/reset-password",
];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

// Accepts a Host header, a URL hostname or a raw socket address. Splitting on the first
// colon only works for IPv4 and would reduce every IPv6 form to "", so a dual-stack
// listener handing back ::ffff:127.0.0.1 would not read as loopback.
function isLoopbackHostname(h) {
  if (!h) return false;
  let name = String(h).trim().toLowerCase();
  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    if (end === -1) return false;
    name = name.slice(1, end);
  } else if (name.indexOf(":") !== -1 && name.indexOf(":") === name.lastIndexOf(":")) {
    name = name.slice(0, name.indexOf(":"));
  }
  if (name.startsWith("::ffff:")) name = name.slice(7);
  return LOOPBACK_HOSTS.has(name);
}

function isLoopbackPeer(request) {
  if (hasTrustedPeerHeaders(request)) {
    return isLoopbackHostname(request.headers.get("x-9r-real-ip"));
  }
  // Bare `next dev` forks its server, so the wrapper never loads and no peer address
  // reaches us. Host is spoofable, so this stays confined to development.
  if (process.env.NODE_ENV === "development") {
    return isLoopbackHostname(request.headers.get("host"));
  }
  return false;
}

export function isLocalRequest(request) {
  // Stamped by custom-server.js when forwarding headers exist: request came through
  // a reverse proxy, so the loopback socket is the proxy hop, not the end-user.
  if (request.headers.get("x-9r-via-proxy")) return false;
  if (!isLoopbackPeer(request)) return false;
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (!isLoopbackHostname(new URL(origin).hostname)) return false;
    } catch { return false; }
  }
  return true;
}

function isPublicLlmApi(pathname) {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function extractApiKey(request) {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);
  const apiKeyHeader = request.headers.get("x-api-key");
  if (apiKeyHeader) return apiKeyHeader;
  const googleApiKeyHeader = request.headers.get("x-goog-api-key");
  if (googleApiKeyHeader) return googleApiKeyHeader;
  return request.nextUrl.searchParams?.get("key") || null;
}

// Restrict event keys before local and CLI bypasses. Rewrites run after this guard.
function isEventKeyRoute(pathname, method) {
  let path = pathname;
  if (path === "/responses" || path === "/codex" || path.startsWith("/codex/")) path = "/api/v1/responses";
  else if (path.startsWith("/v1/v1/")) path = `/api/v1/${path.slice(7)}`;
  else if (path.startsWith("/v1/")) path = `/api/v1/${path.slice(4)}`;
  const routes = new Set([
    "/api/v1/chat/completions", "/api/v1/responses", "/api/v1/responses/compact",
    "/api/v1/messages", "/api/v1/images/generations", "/api/v1/live",
  ]);
  if (method === "OPTIONS") return routes.has(path) || path === "/api/v1/models";
  if (method === "POST") return routes.has(path);
  if (method === "GET") return path === "/api/v1/models";
  return method === "DELETE" && /^\/api\/v1\/live\/[^/]+$/.test(path);
}

async function eventKeyGate(request, pathname) {
  const acceptedKey = extractApiKey(request);
  const suppliedHeader = request.headers.get("x-api-key");
  const unsupportedKeys = [
    request.headers.get("x-goog-api-key"),
    request.nextUrl.searchParams?.get("key"),
    suppliedHeader !== acceptedKey ? suppliedHeader : null,
  ].filter(Boolean);
  // Check every presented credential so one header cannot hide a restricted key.
  for (const key of unsupportedKeys) {
    if (key.startsWith("sk-event-") || await getApiKeyPolicy(key)) return false;
  }
  if (!acceptedKey || unsupportedKeys.includes(acceptedKey)) return null;
  const policy = await getApiKeyPolicy(acceptedKey);
  if (!policy) return acceptedKey.startsWith("sk-event-") ? false : null;
  return isPublicLlmApi(pathname) && isEventKeyRoute(pathname, request.method)
    && await validateApiKey(acceptedKey);
}

async function hasValidApiKey(request) {
  const apiKey = extractApiKey(request);
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}

async function canAccessPublicLlmApi(request) {
  if (isLocalRequest(request)) return true;
  if (await hasValidCliToken(request)) return true;
  return await hasValidApiKey(request);
}

async function canAccessLocalOnlyRoute(request) {
  if (await hasValidCliToken(request)) return true;
  // Browser on host: loopback Host + Origin (blocks tunnel/CSRF) + auth (JWT or requireLogin=false)
  const auth = await isAuthenticated(request);
  if (isLocalRequest(request) && auth.ok) return true;
  return false;
}

async function checkSessionWithRefresh(request) {
  return await handleGuardSession(request);
}

// Read settings directly from DB to avoid self-fetch deadlock in proxy
async function loadSettings() {
  try {
    return await getSettings();
  } catch {
    return null;
  }
}

async function isAuthenticated(request) {
  const guardSession = await checkSessionWithRefresh(request);
  if (guardSession.authenticated) return { ok: true, guardSession };
  const settings = await loadSettings();
  if (settings && settings.requireLogin === false) return { ok: true, guardSession };
  return { ok: false, guardSession };
}

function isPublicApi(pathname) {
  if (isPublicLlmApi(pathname)) return true;
  return PUBLIC_API_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

// Shared with src/proxy.js — the mimo login branch must respect dashboard auth.
export { isAuthenticated };

export const __test__ = {
  isLocalRequest,
  isPublicLlmApi,
  extractApiKey,
  canAccessPublicLlmApi,
  canAccessLocalOnlyRoute,
};

export async function proxy(request) {
  const { pathname } = request.nextUrl;

  // A restricted credential never inherits dashboard or loopback privileges.
  try {
    if (await eventKeyGate(request, pathname) === false) {
      return NextResponse.json({ error: "API key is not permitted for this route" }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: "Unable to verify API key policy" }, { status: 403 });
  }

  // Local-only gate for spawn-capable / host-secret routes.
  if (LOCAL_ONLY_PATHS.some((p) => pathname.startsWith(p))) {
    if (!(await canAccessLocalOnlyRoute(request))) {
      return NextResponse.json({ error: "Local only: CLI token required" }, { status: 403 });
    }
  }

  // Always protected - require valid JWT or local CLI token (machineId-based)
  if (ALWAYS_PROTECTED.some((p) => pathname.startsWith(p))) {
    if (await hasValidCliToken(request)) return NextResponse.next();
    const guardSession = await checkSessionWithRefresh(request);
    if (guardSession.authenticated) {
      const response = NextResponse.next();
      if (guardSession.rotated && guardSession.cookieOptions) {
        const { access, refresh } = guardSession.cookieOptions;
        response.cookies.set(ACCESS_TOKEN_COOKIE, guardSession.newAccessToken, access);
        response.cookies.set(REFRESH_TOKEN_COOKIE, guardSession.newRefreshToken, refresh);
      }
      return response;
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (isPublicLlmApi(pathname)) {
    if (await canAccessPublicLlmApi(request)) return NextResponse.next();
    return NextResponse.json({ error: "API key required for remote API access" }, { status: 401 });
  }

  // Deny-by-default for /api/* — public allow-list bypasses, everything else requires auth.
  if (pathname.startsWith("/api/")) {
    if (isPublicApi(pathname)) return NextResponse.next();
    if (await hasValidCliToken(request)) return NextResponse.next();
    const auth = await isAuthenticated(request);
    if (auth.ok) {
      const response = NextResponse.next();
      if (auth.guardSession?.rotated && auth.guardSession?.cookieOptions) {
        const { access, refresh } = auth.guardSession.cookieOptions;
        response.cookies.set(ACCESS_TOKEN_COOKIE, auth.guardSession.newAccessToken, access);
        response.cookies.set(REFRESH_TOKEN_COOKIE, auth.guardSession.newRefreshToken, refresh);
      }
      return response;
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Protect all dashboard routes
  if (pathname.startsWith("/dashboard")) {
    let requireLogin = true;
    let tunnelDashboardAccess = true;

    try {
      const settings = await loadSettings();
      if (settings) {
        requireLogin = settings.requireLogin !== false;
        tunnelDashboardAccess = settings.tunnelDashboardAccess === true;

        // Block tunnel access if disabled (redirect to login)
        if (!tunnelDashboardAccess) {
          const host = (request.headers.get("host") || "").split(":")[0].toLowerCase();
          const tunnelHost = settings.tunnelUrl ? new URL(settings.tunnelUrl).hostname.toLowerCase() : "";
          if (tunnelHost && host === tunnelHost) {
            return NextResponse.redirect(new URL("/login", request.url));
          }
        }
      }
    } catch {
      // On error, keep defaults (require login, block tunnel)
    }

    // If login not required, allow through
    if (!requireLogin) return NextResponse.next();

    // Verify JWT token or perform sliding refresh
    const guardSession = await checkSessionWithRefresh(request);
    if (guardSession.authenticated) {
      const response = NextResponse.next();
      if (guardSession.rotated && guardSession.cookieOptions) {
        const { access, refresh } = guardSession.cookieOptions;
        response.cookies.set(ACCESS_TOKEN_COOKIE, guardSession.newAccessToken, access);
        response.cookies.set(REFRESH_TOKEN_COOKIE, guardSession.newRefreshToken, refresh);
      }
      return response;
    }

    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Redirect / to /dashboard if logged in, or /dashboard if it's the root
  if (pathname === "/") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}
