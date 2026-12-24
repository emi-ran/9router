# 9Router Basic Fork

Local AI gateway and Next.js dashboard. Chat providers: **Antigravity**, **Codex**,
**OpenCode Free**. Client formats: OpenAI Chat Completions, Responses, Claude and
Gemini. Image generation and Search remain independent media endpoints. Web Fetch
supports **TinyFish** and **Tavily** only.

## Run from source

Use patched Node.js **22.23.4+ (22.x)** or **24.22.1+ (24.x)** and npm.
The npm `undici` dependency and Node's built-in fetch decoder require separate
updates; `npm install` does not patch the installed Node executable. See
`docs/NEXT-SECURITY-UPGRADE.md` for the advisory and runtime verification.

Next.js is pinned to `16.4.6`, the latest security patch of the `16.4` line,
upgraded from `16.4.3`.
`experimental.agentUpgrade: "security"` enables security upgrade reminders;
it does not automatically install updates.

```sh
npm install
npm run dev
npm run build
npm run start
```

Development/start scripts default to port `20127`. CLI launcher defaults to
`20128`. Configure `DATA_DIR` for isolated development/testing storage. Never use
live account storage for tests. Source builds are private package `9router-app`;
upstream published npm/Docker artifacts are not releases of this reduced fork.

The Docker image listens on port `20128` by default. Mount a persistent volume
at `/app/data` and check `GET /api/health` after the container starts.

Keep npm lockfiles and project documentation in Git. Dependency directories,
local Next.js build outputs and Playwright capture logs are ignored; `.env`
files remain private, with `.env.example` available as a tracked template.

Dashboard Material Symbols are self-hosted at `public/fonts/material-symbols-outlined-basic-v1.woff2`.
The font is derived from the installed `material-symbols` package (Apache-2.0;
license alongside the asset), retaining all glyphs and the `FILL` axis while
fixing `GRAD=0`, `opsz=24`, and `wght=400`. When updating that package,
regenerate the asset with `python -m fontTools.varLib.instancer node_modules/material-symbols/material-symbols-outlined.woff2 GRAD=0 opsz=24 wght=400 --output public/fonts/material-symbols-outlined-basic-v1.woff2`
using fontTools with WOFF2/Brotli support. Change the filename and both references
in `src/app/layout.js` and `src/app/globals.css` to invalidate cached copies.

Outbound TLS verification is mandatory: certificate failures are returned without
insecure retry or proxy-to-direct replay. Legacy `STRICT_SSL` is no longer read;
unset, `false` and `0` cannot disable verification. Corporate CAs must be trusted
explicitly through `NODE_EXTRA_CA_CERTS` before starting Node. Do not use
`NODE_TLS_REJECT_UNAUTHORIZED=0`. `strictProxy` still controls direct fallback for
ordinary proxy connection failures; it is independent of certificate verification.

## Event API keys

Create an event key in **Endpoint → API Keys** and set its expiry, USD budget
and feature permissions. Select chat and image models from their active
catalogs. The dashboard converts the local expiry time to UTC. Live also
requires the server-wide setting in **Server Settings**.

The budget uses fixed USD prices set by the administrator. The gateway debits
each chat attempt, image generation attempt or Live session before starting it.
Attempts that fail after dispatch still use credit. Restricted keys use direct
provider/model IDs and can access the enabled chat, Responses, messages, image
generation, Live and model-list routes. Keep dashboard login enabled when
sharing the gateway.

Use a key's three-dot menu to edit or rotate it. Click outside the menu or
press Escape to close it. Editing a key preserves its spending history, including when the budget falls
below the amount already spent. Rotating a key replaces the secret immediately
and preserves its balance and policy. Ordinary keys keep their existing
behavior. Database exports include key policies and spent credit.

## Connect and route

Dashboard Providers connects Codex/Antigravity OAuth accounts. OpenCode Free
requires no OAuth. Dashboard Endpoint & Key supplies client URL and API key.
Configure client manually with `/v1` endpoint and prefixed model:

```text
cx/<codex-model>
ag/<antigravity-model>
oc/<opencode-free-model>
```

Combos retain fallback, round-robin and fusion. Vision adapter selects only
retained, capable chat models. Missing capability returns explicit HTTP 400;
conversation history and images are not discarded to make request fit.
Usage, quota tracking, proxy pools, API keys and password dashboard login remain.

Usage → API keys lists recorded requests, estimated token cost and last use
for each current key. Open a key to see seven days with activity at a time,
including request counts and input/output tokens. Event keys show lifetime
fixed charges in the expanded view. Earlier usage cannot be linked after
a key is rotated, and daily fixed-charge totals are not recorded.

Usage → Details shows individual requests and cached tokens when request
details are recorded. Enable Observability in the dashboard profile to
record future requests. When `ENABLE_REQUEST_LOGS` is set on the server, it
overrides the dashboard toggle for recording request details.

Remember-me and CSRF controls remain; dashboard SSO does not.
Dashboard language is English only. Legacy locale cookies render English without
rewriting stored data. `POST /api/locale` accepts `en`; other values return HTTP 400.

## API

- `POST /v1/chat/completions`, `/v1/responses`, `/v1/messages`
- `GET /v1/models` (retained chat models)
- `POST /v1/images/generations`, `/v1/images/understanding`
- `POST /v1/audio/speech` ([experimental Codex Read Aloud](src/mine/README.md#codex-read-aloud))
- `POST /v1/search`, `/v1/web/fetch`

Image/Search provider credentials stay modality-specific. Media registry entries
must not become generic chat fallback providers.

## Removed scope

Token Saver (RTK, Headroom, Caveman, Ponytail, PXPIPE), CLI configuration tools,
Cowork preset MCP bridges, embedding, legacy TTS and STT providers, video, SystemOne, dashboard SSO,
9Remote, 9English, Tailscale integration and MITM runtime are removed.
Cloudflare Tunnel and local/LAN endpoints remain. No machine VPN services, DNS,
certificates or stored legacy settings are modified by this removal.
CLI launcher remains; `connect` and `xai video`
commands are unavailable. Unsupported legacy provider records stay on disk but
cannot authorize chat, refresh, quota or model enumeration. No destructive
cleanup migration is required.

## Checks

```sh
npm --prefix tests ci
npm --prefix tests run test:basic
npm --prefix tests test
npm run build
```

Native reduced-scope regressions and Vitest use separate discovery. Existing
suite contains upstream-era expectations; current validation status and open
failures are recorded in `docs/BASIC-CLEANUP-STATUS.md`. Passing build does not
prove runtime acceptance.

## License

MIT, preserved in `LICENSE`. Upstream 9Router attribution preserved in Git history
and license. Historical translated/upstream guides are not supported-feature
specifications for this fork.

28 Ekim 2026 güvenlik takibi: lock dosyasındaki body-parser 2.4.0, qs 6.17.0, ip-address 10.7.5 ve geliştirme zincirindeki zod 4.6.7 güncellendi; `npm audit` sıfır bulgu bildirdi.

### Claude Code OAuth on Basic

Opt-in Claude AutoPing sends a short request to `claude-sonnet-5-6` (64 output tokens maximum).
After HTTP acceptance, the next scheduler tick (normally within a minute) bypasses the usage cache.
Only a future five-hour session reset produces `session confirmed` and saves the ping.
A missing or expired reset produces `session unconfirmed` and a 15-minute cooldown.
Pending checks are in memory and do not survive a server restart.
At startup and when a Claude account is switched on, AutoPing requests fresh usage immediately.
Only a confirmed idle session bypasses the recent-ping guard. Active windows, failure cooldowns,
weekly limits and spacing between accounts still apply.

Claude Code (`cc`) can be connected from Providers using its OAuth authorization code. Paste the code returned by Anthropic into the manual input. This uses a Claude subscription and may be subject to Anthropic restrictions or account risk; it is not an Anthropic API-key integration. Claude quota reporting uses the OAuth usage endpoint. The integration has only been tested offline; upstream authentication, models and streaming require live verification.

Claude OAuth authorization attempts are stored in process memory. A restart loses pending attempts, and multi-instance deployments must route the authorization and exchange requests to the same process; otherwise, restart authorization. This state is not shared across instances.

The initial token exchange occurs before a connection exists, so connection proxy pools and strict-proxy settings do not apply to it. The server's environment proxy settings apply, but the shared transport can fall back to a direct connection if that proxy fails. Enforce proxy-only egress outside 9Router if direct traffic must be prohibited.
