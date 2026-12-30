# Donate Protocol — Solana Demo

A Solana-native demo of an agentic trading + automated giving protocol:

> Trading activity creates automated impact. Users trade, copy strategies, automate execution, and route value into charities through Solana infrastructure.

```
TradingView Signal → OpenClaw Agent → Risk Engine → Simulated Solana Trade
  → Profit Event → Donation Trigger → Charity Marketplace → Impact Dashboard
```

Plus a second, non-directional path — give without trading at all:

```
Deposit → Jupiter swap (ramped in tranches) → Yield venue → Harvest
  → Yield split → Charity wallet + re-compound → Principal untouched
```

Every flow in this repo is wired end-to-end with realistic dummy data. No real
funds move; all Solana interactions are simulated against devnet semantics.

## Quick start

```bash
pnpm install
pnpm dev
# http://localhost:3000
```

Optional full stack:

```bash
docker compose up
```

See [`docs/DEMO_WALKTHROUGH.md`](docs/DEMO_WALKTHROUGH.md) for the 6-minute demo
script.

## Surface area

| Route | Purpose |
| --- | --- |
| `/` | Hero / homepage |
| `/connect` → `/connect/tradingview` → `/connect/openclaw` | Wallet + signal + agent onboarding |
| `/connect/mcp` | The MCP connection point — transports, tool catalog, what each tool writes |
| `/dashboard` | Operator overview |
| `/dashboard/signals` | Live signal feed with TradingView chart + signal injector |
| `/dashboard/terminal` | Agent Terminal — every agent decision as a journey, with scanning |
| `/login` | Privy sign-in |
| `/dashboard/tradingview` | TradingView Intelligence — connection, explorer, screener, calendars, alerts |
| `/dashboard/ramp` | Charity Swap Ramp — yield-bearing stables, yield streamed to charity |
| `/dashboard/trade` | Trade Desk — DeFi swaps and centralised spot, quoted and rule-checked |
| `/dashboard/give` | Give — five donation rails, compared on net-to-charity |
| `/dashboard/pledges` | Pledge Pool — earmarked profit, compounding, and what is not yet donated |
| `/dashboard/rules` | Base Rules — the invariants, and the policy dials you do control |
| `/dashboard/strategies` | Copy-trading strategy marketplace |
| `/dashboard/portfolio` | SPL balances + receipts |
| `/dashboard/donations` | Donation impact dashboard |
| `/dashboard/leaderboard` | Top traders, strategies, charities |
| `/dashboard/settings` | Donation routing + Telegram link |
| `/marketplace` | Charity marketplace |
| `/marketplace/[id]` | Charity profile |
| `/onboard` … `/onboard/dashboard` | 7-step charity onboarding |

## Login (Privy)

Sign-in runs through [Privy](https://privy.io). Email or a social account
creates an embedded Solana wallet, so someone can donate without already owning
one; bring-your-own-wallet also works. Donate Protocol never sees a Privy
password.

```
browser → Privy sign-in → Privy access token (ES256 JWT)
  → POST /api/auth/privy → verified against Privy's JWKS
  → httpOnly session cookie (HS256, our key) → currentUserIdAsync()
```

The two halves are kept distinct on purpose. Privy's hooks say whether the
*browser* is signed in; the session cookie says whether the *server* verified
it. They can legitimately disagree — a live Privy session with an expired
cookie — so the UI shows both, and the dot next to your name goes green only
once the server has verified.

| Path | Role |
| --- | --- |
| `lib/privy/config.ts` | browser-safe config; never references the app secret |
| `lib/privy/verify.ts` | verifies the Privy token against Privy's JWKS using `jose` |
| `lib/privy/session.ts` | mints and reads the httpOnly session cookie |
| `app/api/auth/privy/route.ts` | POST exchange · GET session · DELETE logout |
| `app/login/page.tsx` | the login page |
| `hooks/use-privy-auth.ts` | client login synced to the server session |

### Setup

```bash
NEXT_PUBLIC_PRIVY_APP_ID=...   # from the Privy dashboard
SESSION_SECRET=...             # 16+ chars, generate one; no in-repo fallback
```

With either unset, `/login` says which is missing and the exchange returns 503.
It fails closed: an unreachable JWKS is reported as 503 rather than treated as a
passing token, and there is no dev fallback signing key — one that shipped in
the repo would let anyone forge a session.

Verification uses `jose` against Privy's public JWKS rather than
`@privy-io/server-auth`, which adds no dependency and runs under the edge
runtime. `PRIVY_APP_SECRET` is **not** required: it is for Privy's management
API, not for validating a token.

> **If you have a `PRIVY_APP_SECRET` anywhere in your deployment, delete it.**
> This app never reads it, so nothing breaks, and one less copy of a credential
> is one less place it can leak. An app secret was previously committed to this
> repository in eight documentation files; it has been removed from the working
> tree, but **git history still contains it**, so that value must be treated as
> public and rotated in the Privy dashboard. `npm run test:privy` now fails if a
> secret-shaped literal reappears in a tracked file.

### Sign up and sign in

Privy has one authentication call: `login()` creates an account for a new user
and signs in an existing one. So `/signup` and `/login` share a single component
(`components/auth-panel.tsx`) and differ only in copy; which of the two actually
happened is decided **server-side**, by whether `lib/privy/accounts.ts` has seen
the DID before. Privy's own `isNewUser` flag is reported by the browser, which is
why the routing does not read it.

That record is for greeting and routing only, never authorization — it is
in-memory, so a restart makes a returning user look new, and that is tolerable
precisely because nothing is gated on it. Only a verified token exchange writes
to it; reading a session never creates an account.

Both pages are `force-dynamic`. As static pages the "is Privy configured" gate
was evaluated once at build time and frozen into the HTML, so a deployment that
supplied `NEXT_PUBLIC_PRIVY_APP_ID` only at runtime served "Privy is not
configured" permanently. The root layout now passes the app id into
`PrivyWalletProvider` as a prop, and client components gate on that provider's
context rather than on an inlined env var — which also removes a crash where the
provider did not mount but client code still called `usePrivy()`.

```bash
npm run test:privy   # 44 assertions against a running server
```

### Exchange connections

Exchange API credentials are stored sealed, scoped to the signed-in user, and
revocable. `POST /api/exchanges` seals the key, secret and (where the exchange
issues one) passphrase; `GET` returns a masked view; `DELETE ?id=` revokes and
drops the sealed material rather than flagging it.

Sealing lives in `lib/exchanges/crypto.ts` and is **not**
`lib/wallet-encryption.ts`, which falls back to a key committed in this repo and
derives its AES key by `padEnd(32, "0")` — padding is not a KDF. The credential
path instead uses HKDF-SHA256 with a random per-record salt, AES-256-GCM with a
12-byte IV and a retained auth tag, and binds user + record + exchange + field
into both the HKDF `info` and the GCM AAD. A ciphertext therefore cannot be
replayed as another user's record, or as a different field of the same record,
even by someone holding the master key.

```bash
EXCHANGE_ENCRYPTION_KEY=...    # 32+ chars; no fallback, unset means 503
npm run test:exchange-crypto   # 22 assertions, no server needed
npm run test:exchange-validate # 22 assertions, no server needed
npm run test:exchange-store    # 24 on the map, 53 with DATABASE_URL set
npm run test:exchange          # 44 assertions against a running server
```

#### Credential validation

`POST /api/exchanges` checks a credential against the exchange by signing a
request to a **read-only balance endpoint** — enough to prove the key
authenticates, without exercising a permission we do not want to use. Pass
`validate: false` to skip it, `PUT /api/exchanges?id=` to re-check later (rate
limited per connection, since each check is an outbound call and exchanges
throttle by key), and `EXCHANGE_VALIDATION=off` to disable probing entirely
where a deployment permits no egress.

Four outcomes: `valid`, `rejected`, `unreachable`, `unsupported`. Two rules
about them:

- **A rejected credential is still stored.** The signing is ours, so if an
  adapter were subtly wrong, discarding would destroy a working key on our
  mistake. Visible rejection is recoverable both ways — retype or revoke.
- **Nothing unexpected is ever `valid`.** An unparseable body, an HTML error
  page, a timeout and a geo-block all classify as `unreachable`. A validator
  that fails open is worse than none, because it launders an unchecked
  credential as a checked one.

Adapters exist only for **Kraken, OKX and KuCoin**, because only those signing
schemes could be verified against the live API. These exchanges answer
differently for an unknown key than for a bad signature, so a well-formed
request bearing a key they have never seen is a real proof of correct signing —
all three returned the *key* error, not the *signature* error:

```
Kraken  HTTP 200  {"error":["EAPI:Invalid key"]}                   (not Invalid signature)
OKX     HTTP 401  {"code":"50111","msg":"Invalid OK-ACCESS-KEY"}   (not 50113)
KuCoin  HTTP 401  {"code":"400003","msg":"The API key does not…"}  (not 400005)
```

Binance and Bybit have no adapter because that proof was unavailable: they
answer `451` (restricted location) and `403` (CloudFront country block)
respectively from this deployment. Coinbase has none because it has two
incompatible key generations (legacy HMAC and CDP ES256) and a key does not say
which. All three report `unsupported` rather than a guess, and the catalog
carries the reason.

Storing or validating a credential is still not permission to trade.

Three deliberate properties: every verb needs a verified session (`requireUserId`,
not the demo-fallback helper, so a live secret is never filed under a shared demo
identity); an unknown id and someone else's id get the same 404, so revocation
cannot be used to probe for other users' connections; and storing a credential
is not permission to trade — nothing places an order, and execution would still
pass the Risk Engine and the user's own policy.

#### Where connections live

With `DATABASE_URL` set, connections are rows in `exchange_connections`
(`prisma/schema.prisma`) and survive a restart. Without it they live in a map in
the server process and do not, which keeps the app runnable with no database at
all. `GET /api/exchanges` reports which, as `storage`, because the difference is
visible to the user.

```bash
DATABASE_URL=postgresql://…   # optional
npm run db:migrate            # create the table
```

The table holds **ciphertext only**: the three credential columns are sealed
envelopes bound to the user, the connection and the field, so a dump or a
replica of it discloses nothing without `EXCHANGE_ENCRYPTION_KEY`, and a row
moved to another user or another column will not open. There is no column that
could hold a plaintext key. Revoking empties those columns rather than setting a
flag — the row stays as a record that the connection existed, with nothing left
in it to open.

Two decisions worth knowing about:

- **A configured database is required, not preferred.** If `DATABASE_URL` is set
  and the database cannot be reached, or `prisma generate` never ran, requests
  fail loudly. Falling back to memory would look like a user's stored
  connections vanishing on a bad deploy while newly submitted credentials were
  sealed into something the next restart throws away.
- **The rules live above both backends.** Ownership, the per-user cap, the
  validation cooldown and what a revoke destroys are implemented once, in
  `lib/exchanges/store.ts`; the backends only find, insert, update and count. A
  memory backend that drifts from the table is the obvious failure here, so
  `exchange-store-test.ts` runs the *same* assertions against both and the run
  is complete only when both pass. CI gives it a real Postgres, and also replays
  all 44 HTTP assertions against a Postgres-backed server.

The suite covers what matters: forged, unsigned, expired, wrong-audience and
HS256-where-ES256-is-required tokens are all rejected and issue no cookie;
session cookies signed with the wrong key (including the repo's old JWT default)
are not accepted; a byte-flip invalidates a valid one; and logging in actually
changes the acting user — `/api/tradingview/connection` is scoped to the
session DID with a cookie and falls back to the demo identity without one.

### What a login does and does not grant

Signing in establishes *identity*. It confers no trading authority: execution
still passes the Risk Engine and the user's own policy, exactly as an
unauthenticated signal would. `currentUserIdAsync()` is the single seam every
TradingView and ramp route reads, so a login takes effect everywhere at once.

The TradingView **alert webhook** is deliberately excluded — TradingView posts
from its own servers with no cookie, so it authenticates by webhook token and
attributes alerts to the demo identity. Mapping token → user is its own change.

## TradingView official MCP integration

TradingView is wired in as the **market intelligence** layer, through the
official MCP server and its OAuth 2.1 flow. Donate Protocol never asks for a
TradingView password and there is no scraping layer.

The separation the whole design turns on:

| Layer | Owns |
| --- | --- |
| TradingView MCP | market data, screening, technical, news, fundamentals, calendars, watchlists, alerts |
| Donate Protocol | strategy orchestration, **risk**, copy trading, donations, audit |
| CCXT / exchanges | execution venue |

TradingView produces intelligence. Donate Protocol's Risk Engine — which has no
TradingView dependency — decides whether a signal is eligible and at what size.
A TradingView recommendation is one input to that decision and can only ever
*reduce* confidence; it never authorizes a trade on its own.

```
TradingView MCP → Market Intelligence → Strategy → Signal Normalizer
  → Risk Engine → Execution Intent → Paper / Approved Live
  → Exchange Connector → Reconciliation → Donation → Audit → Telegram
```

### Modules

| Path | Role |
| --- | --- |
| `lib/tradingview/catalog.ts` | **the only file naming remote MCP tools** — capability → tool name, cache TTL, priority, verification state |
| `lib/tradingview/oauth.ts` | OAuth 2.1 + PKCE, RFC 8414/9728 discovery, refresh, revocation |
| `lib/tradingview/mcp-client.ts` | Streamable HTTP transport (JSON-RPC + SSE), session, 401/429 semantics |
| `lib/tradingview/connector.ts` | cache → rate limit → single-flight → invoke → retry → audit → degrade |
| `lib/tradingview/rate-limit.ts` | per-user token bucket (~100/min) with a priority queue |
| `lib/tradingview/cache.ts` | TTL cache, single-flight, stale-while-broken |
| `lib/tradingview/symbols.ts` | `EXCHANGE:TICKER` normalization and interval coercion |
| `lib/pipeline/audit.ts` | append-only hash-chained ledger, correlation IDs, credential redaction |
| `lib/pipeline/signal.ts` | Signal Normalizer — one shape for every signal source |
| `lib/pipeline/risk-engine.ts` | independent risk decision and sizing |
| `lib/pipeline/execution-intent.ts` | the only object an exchange connector accepts |
| `lib/pipeline/webhook-security.ts` | token, HMAC, timestamp window, replay suppression |
| `lib/agent-tools/market-intelligence.ts` | the permissioned agent tools |
| `lib/exchanges/crypto.ts` | the sealing boundary — HKDF + AES-256-GCM, context-bound |
| `lib/exchanges/store.ts` | connection rules: ownership, cap, cooldown, revocation |
| `lib/exchanges/db.ts` | the Prisma client, the one table, and row ⇄ record |
| `lib/exchanges/validate.ts` | per-exchange signers for read-only balance probes |
| `prisma/schema.prisma` | `exchange_connections`, ciphertext columns only |

### Setup

1. Set `TRADINGVIEW_OAUTH_CLIENT_ID` and `TRADINGVIEW_OAUTH_REDIRECT_URI`.
2. Visit `/dashboard/tradingview` and connect. You authorize on TradingView.
3. Reconcile the catalog against the live server:

```bash
TRADINGVIEW_ACCESS_TOKEN=... npm run tv:reconcile
```

   This is **required before production**. The catalog's remote tool names are
   a documented expectation until `tools/list` confirms them — every entry
   ships `verified: false`. Fix any mismatch in `catalog.ts` alone, flip the
   entries to `verified: true`, then set
   `TRADINGVIEW_REQUIRE_VERIFIED_TOOLS=true` so the connector refuses anything
   unreconciled.

### Alert webhook

Set `TRADINGVIEW_ALERT_TOKENS` (comma-separated), optionally
`TRADINGVIEW_ALERT_SIGNING_SECRET`, and point a TradingView alert at
`/api/webhooks/tradingview/alert/<token>`:

```
verify (token · optional HMAC · timestamp window) → deduplicate by payload digest
  → normalize → audit → enrich with market context → Risk Engine
  → execution intent (paper or live per policy)
```

An alert never reaches an exchange directly. Rejections are recorded, replays
answer 200 so TradingView stops retrying, and unknowns — a calendar that could
not be fetched — are treated as risk rather than as an all-clear.

```bash
npm run test:security      # 30 assertions against a running server
npm run test:tradingview   # 42 assertions against a running server
```

## Charity Swap Ramp

`/dashboard/ramp` is the give-the-yield tool. It swaps a deposit into a yield
venue, keeps the principal, and streams a chosen share of the **yield only** to
a charity wallet on every harvest.

The stable leg is never flat: idle USDC is lent out (Kamino, marginfi), held as
a yield-bearing stable (PYUSD), or LP'd into a tight stable pair (Orca), so a
dollar-denominated position still throws off a harvestable stream. Liquid
staking venues (JitoSOL, Marinade) are available for anyone who wants the
principal to ride SOL instead.

"Ramping" means the swap in is split into N tranches spaced over time rather
than one market order. That cuts price impact but deploys capital later, so the
console reports both sides of the trade-off and the net.

- `lib/yield-venues.ts` — venue catalog (APY, compounding, risk, depth, fees)
- `lib/charity-ramp.ts` — pure, deterministic projection engine: tranche
  quoting, square-root price impact, day-by-day accrual, harvest-time donation
  skim (donated yield stops compounding), ramp-vs-lump-sum comparison
- `lib/ramp-store.ts` — in-memory position store (swap for Prisma before real custody)

APY and depth figures are demo values. Wire each venue to its own rate API
before mainnet.

### Security regression

```bash
npm run dev            # or next start
npm run test:security  # BASE_URL=http://localhost:3000 by default
```

`ramp-security-test.js` pins the properties that keep the ramp webhook safe:
the token gate (including case, whitespace and traversal variants), bounded
fills so replayed alerts cannot deploy past the schedule, input clamping on
`/api/ramp`, malformed bodies failing closed with 400 rather than 500, and no
secret-shaped keys in responses.

### Webhook authentication

All three webhook routes take their tokens from one place,
`lib/pipeline/webhook-tokens.ts`:

| Source | Notes |
| --- | --- |
| `TRADINGVIEW_ALERT_TOKENS` | comma-separated, the documented setting |
| `WEBHOOK_SECRET` | single token, the repo's older setting |
| `demo123` / `demo456` | **non-production only** — what keeps `npm run test:demo` and the curl snippets below working locally |

**In production with neither variable set, every webhook request is rejected
with 503.** The demo tokens are unavailable once `NODE_ENV=production`, so a
deployment cannot inherit a credential that is published in this README.

`POST /api/webhooks/tradingview` has no `:token` path segment, so it accepts the
token as an `x-webhook-token` header, an `Authorization: Bearer` value, or a
`?token=` query parameter (the header is preferred; a query parameter lands in
access logs). Its `GET` history is gated too — that response carries wallet
addresses and donation amounts.

Prefer `/api/webhooks/tradingview/alert/:token` for anything new: it runs the
full verify → deduplicate → normalize → risk → intent pipeline.

## Base rules for trading and donation

Every trade and every donation is checked against one rulebook in
[`lib/rules/trading-donation.ts`](lib/rules/trading-donation.ts), and the
rulebook has two tiers that are deliberately not alike.

**Invariants** are not configurable. There is no dial for them anywhere in the
app, the API or the MCP server, and the checks that enforce them ignore policy
entirely:

| Code | Statement |
| --- | --- |
| `managed_principal_never_donated` | Principal under management is never the source of a donation |
| `risk_approval_required` | No live trade without an independent risk approval |
| `no_direct_alert_execution` | A TradingView alert never reaches an exchange directly |
| `paper_first` | Live execution is off until explicitly switched on |
| `verified_charity_only` | Funds settle only to a verified charity |
| `donation_is_final` | A recorded donation is not clawed back |
| `every_decision_audited` | Every verdict lands in the audit ledger with a correlation ID |

**Policy** is the part you do control: notional and exposure caps, slippage
ceiling, which exchanges and rails are allowed, donation rate, funding source,
dust floor, daily cap. `normalizePolicy` clamps rather than rejects — an
out-of-bounds value comes back corrected, with a `corrections` entry saying what
changed and why, so a bad submission never silently widens anything. Policy can
only ever be stricter than the invariants. `DEFAULT_POLICY` is the strictest
setting in the file: live trading off, $1,000 notional, yield-only funding.

A pledge interacts with the donation rate: setting a rate below
`pledgedMinRatePct` raises it back up and reports the correction. The pledge is
a floor, not a suggestion.

The rulebook is pure — no I/O, no clocks beyond an injected `now`, no
randomness — so a verdict is reproducible from the audit ledger, and the server
and the client render the same numbers.

### Donation rails

[`lib/donations/rails.ts`](lib/donations/rails.ts) carries five ways to give,
and `/dashboard/give` compares them on what actually reaches the charity:

| Rail | Custody | Arrives | Funded by |
| --- | --- | --- | --- |
| `wallet_direct` | self | instantly | a gift |
| `yield_stream` | protocol | per harvest | yield |
| `trade_skim` | protocol | per closed trade | realized profit |
| `exchange_withdraw` | the exchange | in its withdrawal window | a gift |
| `recurring_dca` | self | per installment | a gift |

`railAvailability` returns *every* rail with `{ available, enabled, missing }`
rather than filtering, because "you turned this off" and "you haven't connected
an exchange yet" are different answers and a filtered list conflates them.

Which rail is cheapest genuinely depends on size: a flat withdrawal fee
dominates a $20 gift and disappears into a $5,000 one. The comparison is
computed, not ranked once and hardcoded. Fees are estimates
(`FEES_ARE_ESTIMATES`), net-to-charity floors at zero rather than going
negative, and a rail whose fees would eat more than 2% of the gift says so.

A donation's funding `source` is read from the rail's own declaration, never
from the request body, so a caller cannot relabel a `yield_stream` draw as a
gift to slip past the invariant.

### Trade desk

[`lib/trading/desk.ts`](lib/trading/desk.ts) quotes both venue kinds for the
same market: an AMM swap, whose price impact grows with size, and centralised
spot, whose taker fee does not. `compareVenues` ranks them on total cost in
basis points, so the cheaper venue changes with notional rather than being a
fixed preference.

`LIVE_EXECUTION_WIRED` is `false` and exported, so every surface states that
plainly instead of implying a capability. `planTrade` returns a plan even when
the rules refuse the trade — a refusal is renderable, with the violation and
whether it came from an invariant or from your own policy.

### MCP connection point

The MCP server exposes the rulebook, the rails and the desk as nine read-only
tools, so an agent can check a donation or a trade before proposing it:
`get_trading_donation_rules`, `check_donation_rules`, `check_trade_rules`,
`list_donation_rails`, `quote_donation`, `compare_donation_rails`,
`quote_trade`, `compare_trade_venues`, `list_exchanges`.

The server holds no session, so every tool evaluates against `DEFAULT_POLICY`
with an optional `policy` override run through `normalizePolicy`. Each response
carries `policyUsed` and `policyCorrections`, so an agent can never mistake the
defaults for the operator's actual settings.

`GET /api/mcp` and [`/connect/mcp`](app/connect/mcp/page.tsx) are the connection
point: both transports with paste-ready client config, the tool catalog with a
`writes` label per tool, and `canMoveFunds: false`. The descriptor returns
nothing user-specific. The catalog itself lives in
[`lib/mcp/catalog.ts`](lib/mcp/catalog.ts) so the route and the server cannot
drift — `pnpm mcp:smoke` asserts drift in both directions.

### Modules

| File | Role |
| --- | --- |
| `lib/rules/trading-donation.ts` | the rulebook — invariants, policy, clamping, both verdicts |
| `lib/rules/store.ts` | per-user policy; a restart falls back to the strictest default |
| `lib/donations/rails.ts` | the five rails, availability, and fee-aware quoting |
| `lib/donations/ledger.ts` | recorded donations and the UTC-day cap |
| `lib/trading/desk.ts` | markets, venue quoting, comparison, trade planning |
| `lib/mcp/catalog.ts` | the one tool catalog the route and the server share |
| `services/mcp-server/src/tools-rules.ts` | the nine read-only MCP tools |

### Tests

```bash
npm run test:trading-rules    # 71 assertions, no server needed
npm run test:trading-surface  # 74 assertions against a running server
npm run test:mcp-security     # 38 assertions against a running server
npm run mcp:smoke             # 34 checks against the MCP server over stdio
```

`/api/mcp` is unauthenticated by design, so everything it returns is returned
to anybody. `mcp-security-test.js` pins what makes that safe rather than
negligent: the descriptor is byte-identical with no cookie and with two
different sessions, it carries no credential-bearing field at any depth, and
its `canMoveFunds: false` is checked against the catalog it is generated from
instead of being taken at its word. It also covers the write routes failing
closed, a forged cookie not being a session, the funding source coming from
the rail rather than the request body, and no policy a user may set talking
the rulebook out of an invariant.

The rules suite leans on load-bearing negatives: managed principal is refused
under the default policy, under a hand-built maximally permissive one, and even
when the recipient is an approved verified charity. It also asserts that the
venue comparison returns a different answer at $200 than at $2,000,000 — if
that ever stops being true, the comparison is decorative.

## The pledge pool

A donation rail moves money now. The pledge pool is for money that is
*earmarked and not moved yet* — profit skimmed for a charity that can be put
back into another trade to grow the eventual gift.

That needed a state the ledger could not express. A donation record is either
settled or `deferred` by the dust floor; neither describes an amount that is
promised to a charity and can still shrink. So
[`lib/donations/pledge-pool.ts`](lib/donations/pledge-pool.ts) adds the missing
state rather than weakening `donation_is_final`:

| State | Meaning | Can it ride again? |
| --- | --- | --- |
| `pledged` | committed from profit, still at risk | yes — this is the bag |
| `locked` | withdrawn from trading, irrevocable | no |
| `settled` | transferred to the charity | no — `donation_is_final` governs |

Transitions only run forward. Nothing returns to a previous state, so a settled
donation is never reversed and a locked one is never put back at risk.

### Why risking it is defensible

`managed_principal_never_donated` already restricts donatable money to yield and
realized profit, and the pool inherits that in its type: `PledgeSource` cannot
be `managed_principal`, and cannot be `gift` either — a gift is the donor's own
money rather than upside, and giving does not imply consent to stake it. The
consequence is structural rather than configured: **a re-stake that loses can
only ever lose money that was upside in the first place.** Principal is
unreachable from here by construction, not by a flag.

The second guard is that a bag is never leveraged. A loss larger than the stake
is capped at the stake and the cap is reported, so a bag can shrink to zero but
never go negative and never reach beyond itself.

### The reporting boundary is an invariant

The rulebook gained an eighth invariant,
`pledge_at_risk_is_never_donated`: an amount still at risk is never counted as
donated, shown to a charity as donated, or added to a donation total. It is an
invariant rather than a convention because a charity's number would otherwise
depend on a trade that has not finished.

`GET /api/donations/pledges` therefore returns **no single "donated" figure**.
It returns `pledgedUsd`, `lockedUsd` and `settledUsd` separately, so a caller
has to choose which question it means — and only `settledUsd` means the charity
has the money. `compoundedUsd` is signed and can be negative; a pool view that
only ever showed growth would be lying by omission about what re-staking is.

### Conditional pledges, and why they are not a wager

[`lib/donations/conditional-pledge.ts`](lib/donations/conditional-pledge.ts)
carries the "give 10% or 5%?" prompt and the profit threshold: clear the bar and
a larger share goes to the charity.

This is a conditional transfer on a position the trader already holds, not a
bet, and the code says why rather than leaving it to a product doc. There is no
pool — a pledge is computed from the trader's own trade. There is no chance
mechanism and no draw. And there is no prize: clearing the bar never pays the
trader anything, it pays the *charity* more, so the trader's upside is strictly
lower when the condition triggers. That last property is asserted in the test
suite, so it cannot quietly stop being true. `POOLED_STAKING_IMPLEMENTED` is
exported as `false` and surfaces state it.

Pooled, player-versus-player staking is deliberately not built. It would likely
need Gambling Commission licensing or society-lottery registration in the UK,
which is a decision for a lawyer rather than a commit.

### Modules

| File | Role |
| --- | --- |
| `lib/donations/pledge-pool.ts` | states, transitions, re-stake guards, totals |
| `lib/donations/conditional-pledge.ts` | the split prompt and the profit threshold |
| `lib/donations/pledge-store.ts` | per-user bags; in memory, and says why that is the weakest link |

### Tests

```bash
npm run test:pledge-pool     # 100 assertions, no server needed
npm run test:pledge-surface  # 37 assertions against a running server
```

### Not done

The trade outcome that resolves a ride is supplied by the caller
(`outcomeSource: "client_supplied_simulation"` in every response). That is
acceptable only because nothing here executes — `LIVE_EXECUTION_WIRED` is
`false` and every settlement is simulated. Before live execution, `resolve` must
read the P&L from the execution layer against the originating intent and stop
accepting it from the request body.

The store is in memory, and this is the module that most needs a database
first: losing a policy on restart falls back to the strictest default, but
losing a *pledge* erases a claim a charity held.

## The agent terminal

The audit ledger already records everything the agent does, each event tagged
with a correlation id. What it could not tell you was the shape of a journey:
whether a signal reached an exchange, where it stopped, and whether stopping was
the system working or the system breaking. Reading a flat feed to answer that
means rebuilding the pipeline in your head on every row.

[`lib/pipeline/trace.ts`](lib/pipeline/trace.ts) groups events by correlation id
and computes the one thing a monitor needs: **how far did it get, and why did it
stop there.**

### A refusal is not a breakage

This is the distinction the whole surface turns on. A trace that ends at
`risk_decision` with outcome `rejected` is not incomplete — the risk engine did
its job and the signal never became an order. So `TraceDisposition` separates
three endings a naive "did it finish" check would collapse into one:

| Disposition | Meaning | How the terminal draws it |
| --- | --- | --- |
| `running` | still in flight | amber |
| `completed` | ran to the end of its path | lime |
| `refused` | a stage said no, on purpose | **teal — as calm as completed** |
| `broken` | stopped without finishing *and* without a refusal | rose, and the only prominent tile |

Only `broken` is a problem. A monitor that paints every short journey amber
trains its operator to ignore amber, and then the one journey that really did die
mid-flight looks like all the others. The test suite asserts the separation from
several angles, including that the aggregate counts never sum `refused` and
`broken` into a single "did not complete" figure.

### Not every trace visits every stage

A manual donation has no `risk_decision`; a credential check has no pipeline at
all. The furthest stage reached is computed from the events actually present,
never by assuming a fixed list, and `expectedNext` is offered only when the
stages seen establish which path the trace is on — guessing a next stage for a
credential check would invent a pipeline it was never on.

Events are ordered by the ledger's `seq`, not by timestamp: two events can share
a millisecond, and a timestamp sort would make the terminal flicker between
renders.

### Scanning

`GET /api/terminal` filters by disposition, by any stage the trace touched, by
free text across summaries and ids, and by whether anything degraded or errored.
`refusalsByStage` answers the question an operator actually has when a strategy
is not trading: *what is stopping it.* A high count there is usually a policy set
tighter than the strategy expects, not a bug.

Two safeguards in the response:

- **`statsUnfiltered` rides along**, so a filter can never hide a broken trace.
  The page shows a banner and a one-click escape when it would.
- **The chain check runs on every request**, not behind a flag, and is rendered
  above everything else. If the hash chain is broken then every trace below it is
  an unreliable record, and no amount of green elsewhere should reassure anyone.

### Scoped to the caller

`/api/terminal` returns only the calling user's traces and has **no `all=1`
escape hatch**. An audit summary names users, markets and amounts, and this
codebase has no operator role to gate an all-users view behind; until there is
one, the honest default is that a caller sees their own agent and nothing else.
The response says so in `scope.note` rather than leaving it implied, and the
surface suite asserts that `?all=1` returns nothing cross-user.

### Modules

| File | Role |
| --- | --- |
| `lib/pipeline/trace.ts` | grouping, dispositions, scanning, aggregates |
| `app/api/terminal/route.ts` | the caller-scoped read, with the chain check |
| `app/dashboard/terminal/page.tsx` | the live monitor |

### Tests

```bash
npm run test:trace             # 61 assertions, no server needed
npm run test:terminal-surface  # 30 assertions against a running server
```

The surface suite generates its traces through real code paths — funding a
pledge writes a `donation` event, and funding one from managed principal writes a
refused one — rather than synthesising events, so a grouping bug that a
hand-built event would step around still gets caught.

## The per-trade donation prompt

The split maths could already compute the choices. What it could not do was
*hold a question open*. A prompt is a decision the agent raised and the trader
has not yet made: attached to one closed trade, answerable once, and — the part
that matters — it resolves on its own if nobody answers.

### Silence resolves to the pledge, not to nothing

This is the design decision the module turns on, and it follows from the
rulebook rather than from taste. `pledgedMinRatePct` is described there as *a
public pledge*. A promise that evaporates when its owner stops clicking is not a
promise. So an unanswered prompt does not expire into a zero donation — it
settles at the pledged floor, and `resolvedBy` records that the floor rather
than the trader decided it.

The same reasoning removes "decline" as a state. A trader may always give *more*
than they pledged and never less, so declining is answering at the floor.
Modelling a separate `declined` state would model an outcome the pledge forbids,
and would invite a UI that offers it. There are three states and none of them is
"gave nothing":

| State | Meaning |
| --- | --- |
| `open` | raised, waiting on the trader |
| `answered` | the trader chose a share |
| `auto_resolved` | the window closed, and the pledged floor applied |

### Answering is what opens a bag

An answered prompt funds a pledge in the pool from `realized_profit`, carrying
the prompt's correlation id — so the terminal shows one journey from the trade
to the bag. A prompt that resolved without creating a pledge would look correct
in its own response and quietly give the charity nothing, so the surface suite
asserts the bag really appears in the pool, funded from the right source and
attributed to the originating trade.

### One trade asks once

A trade closes once, so it gets one prompt. Checked against *every* state rather
than only `open`: a trade whose prompt was already answered must not be able to
raise a second one and pledge twice from the same profit.

### The sweep is explicit, and that is deliberate

Something has to notice the window closed. Two tempting designs were rejected.
Sweeping inside `GET` would make a read mutate state and — worse — would mean the
pledged floor only ever applies when somebody happens to look, making the promise
depend on traffic. Sweeping inside `answer` would only catch users already
active.

So `action: "sweep"` is explicit and stands in for the scheduled job a real
deployment needs. `GET` reports `lapsed` **without** settling it, so the gap
between "should have settled" and "has settled" is visible rather than quietly
papered over, and the page shows it as a warning.

### Modules

| File | Role |
| --- | --- |
| `lib/donations/prompt.ts` | the lifecycle, the floor rule, threshold interaction |
| `lib/donations/prompt-store.ts` | per-user prompts, one per trade |
| `app/api/donations/prompts/route.ts` | raise, answer, sweep — and the pledge each creates |

### Tests

```bash
npm run test:prompt           # 60 assertions, no server needed
npm run test:prompt-surface   # 43 assertions against a running server
```

The prompt window is 24 hours, so the *settlement* of a lapsed prompt cannot be
driven over HTTP without adding API surface purely to make it testable. That path
is covered in `prompt-test.ts`; the surface suite checks the sweep's boundary
behaviour instead and says so in its header.

## API

- `POST /api/webhooks/tradingview/:token` — TradingView webhook ingestion.
  Send `{"action":"ramp"}` instead of a trade payload and each alert deploys the
  next Charity Ramp tranche, so DCA follows your chart rather than a clock.
- `POST /api/tradingview/oauth/start` — begin OAuth 2.1 + PKCE
- `GET /api/tradingview/oauth/callback` — code exchange, then catalog reconciliation
- `GET|POST /api/tradingview/connection` — status, health, capabilities; refresh or disconnect
- `POST /api/tradingview/intelligence` — read-only market intelligence ops
- `POST /api/webhooks/tradingview/alert/:token` — secure alert ingestion
- `GET /api/audit` — audit ledger; `?correlationId=` traces one signal end to end
- `GET /api/terminal` — the agent terminal: this caller's traces, counts, refusal breakdown and a chain check
- `POST /api/auth/privy` — verify a Privy token and mint the session; `GET` reads it, `DELETE` clears it
- `GET /api/ramp` — venue catalog, charities, open positions
- `POST /api/ramp` — `{"action":"quote"}` for a projection, `{"action":"execute"}` to open a position
- `POST /api/openclaw/run` — Full agent pipeline simulation
- `GET /api/charities`, `/api/charities/:id`
- `GET /api/strategies`, `/api/signals`, `/api/donations`
- `GET|PUT|DELETE /api/rules` — the rulebook: invariants, policy, bounds, rails. `PUT` clamps rather than rejects
- `GET|POST /api/donations/rails` — rail catalog with per-rail quotes; `POST` runs the rules and writes a receipt (422 when the rules refuse)
- `GET|POST /api/donations/pledges` — the pledge pool: fund a bag from realized profit, let it ride, resolve the ride, lock it, settle it
- `GET|POST /api/donations/prompts` — the per-trade donation prompt: raise one on a closed trade, answer it, or sweep the lapsed
- `GET|POST /api/trade/quote` — markets, venues and taker fees; `POST` quotes a trade and returns the rulebook's verdict
- `GET /api/mcp` — the connection point descriptor: transports, tool catalog, what each tool writes

## Solana program

`programs/donate_protocol` — Anchor program with:

- `DonationVault` PDA (vault_id, donation_bps, strategy_id, total_volume)
- `StrategyVault` PDA (strategy_owner, followers, pnl)
- `CharityRegistry` PDA (charity_wallet, category, verified, total_received)
- `record_trade_and_donate` instruction emits `DonationEvent`

Configured for Solana **devnet** in `Anchor.toml`.

## Services

- `services/telegram-bot/` — Telegram bot with `/start /portfolio /pnl /signals /donations /charities /leaderboard`
- `services/mcp-server/` — MCP server exposing Donate Protocol tools to OpenClaw or any MCP-compatible agent

## Audit ledger scope

`GET /api/audit` is scoped to the calling user. Two cross-user reads existed on
this route and are now closed.

**`?all=1` dropped the user filter entirely.** An unauthenticated caller — no
cookie at all — received every user's audit events, Privy DIDs included.
Verified against a running server before the fix: 74 events across multiple
identities. After: 0 events, 0 identities.

The flag was removed rather than gated behind an operator token. A token is
another secret to store, rotate and leak, and nothing actually needed the
capability: the only caller was `tradingview-pipeline-test.js`, and it used the
response for chain verification and stage counts. `verifyChain()` already walks
the whole ledger and returns a verdict rather than rows, and `ledgerStats()` is
aggregate, so neither depended on the flag. That suite passes unchanged with
`all=1` dropped.

**`?correlationId=` filtered on the ID alone**, which made the ID itself the
entire authorisation. IDs carry 64 bits of entropy so they are not guessable,
but they travel — logs, referrer headers, screenshots, shared links — and an ID
that escapes should not hand over the trace behind it. `audit.trace()` now takes
a caller to scope to.

### Why removing the flag was sufficient

`currentUserIdAsync` never returns null; it falls back to the demo identity,
which is what keeps the unauthenticated demo working. So an anonymous caller
reads the demo user's rows and nobody else's, and with `all=1` gone there is no
remaining way to ask this route for rows belonging to someone else.

`stats` stays ledger-wide. It reports per-stage counts and the oldest and newest
timestamps — activity volume, carrying no identity and no payload.

### The regression test fails against the old code

`audit-scope-test.js` (21 assertions) asserts the *absence* of a capability,
which is easy to get wrong: a test that only checked "Alice sees her own events"
would pass just as happily against the leaking version. So two users each fund a
pledge and then each is asked to read the other's.

It was run against the pre-fix route to confirm it actually catches the bug —
**7 assertions fail there**, naming both exposures, including an anonymous
caller seeing two distinct DIDs.
## Stable ramp

[`lib/charity-ramp.ts`](lib/charity-ramp.ts) plans a ramp — it splits a notional
into tranches, models price impact and venue fees, and projects yield and
donations — but never touches a chain. [`lib/ramp/stable-ramp.ts`](lib/ramp/stable-ramp.ts)
is the execution leg: it turns that plan into Circle App Kit swap requests.

Everything in that module is pure, so the whole surface is testable without a
wallet, a network or a key. `stable-ramp-test.ts` covers it with 33 assertions.

### Keyless by construction

Swaps run in the browser against the wallet the user has already connected, so
**no private key, Circle API key, entity secret or kit key exists anywhere in
this codebase**. A kit key is a secret and would only ever be legal server-side;
this ramp has no server-side signer by design, and there is no `NEXT_PUBLIC_`
variable to put one in.

Two invariants are enforced structurally rather than by convention:

- `kit.swap()` has exactly **one** call site, reachable only from the Swap
  button's click handler. It is never called from an effect, during render, or
  after an estimate resolves.
- The Swap button does not render until a quote is on screen, so the reviewed
  amount, estimated output, slippage and fees are always visible before the
  click that moves funds.

### Slippage is derived, not defaulted

App Kit's default tolerance is 300 bps. The ramp instead derives each tranche's
tolerance from the price impact the planner already modelled for that tranche,
plus headroom, clamped to 10–300 bps.

The reason is that the two numbers describe the same trade. A tranche whose
modelled impact is 0.4%, quoted against a flat 3% tolerance, would accept eight
times the loss the plan assumed — and the projection the user approved would
stop describing what they actually got. The clamp matters in both directions:
below the floor ordinary volatility fails every swap, and above the ceiling
MEV sandwiching becomes profitable.

### The Arc guard

On Arc the native gas asset **is** USDC, so a `USDC ↔ NATIVE` pair is the same
asset in both directions. `isArcSameAssetNoOp` catches it during validation,
before anything is estimated — routing a same-asset pair can otherwise return a
plausible-looking quote and fee for an exchange that does nothing.

### Destinations are stables only

A ramp settles into `USDC`, `EURC`, `USDT`, `PYUSD`, `DAI` or `USDE`. Ramping
into a volatile asset is a trade wearing a ramp's name, and would route around
the trade desk's risk checks. Ramping a token into itself is refused too, rather
than emitting a zero-value swap that still pays an aggregator fee.

### Not wired yet

The EVM provider comes from Privy. A Solana provider is **not** connected: the
app reaches Solana through its own wallet-adapter context rather than exposing a
Wallet Standard provider object, so wiring one would mean guessing at an
interface. The panel takes it as a prop, so it is a one-line change once that
context exposes the provider; until then the panel says plainly that no Solana
wallet is connected.

Swaps route through a third-party DEX aggregator (currently LiFi), which may
vary by route and is subject to its own terms. The panel states this, that
mainnet swaps move real funds, and that an estimate is not a guarantee.

## Landing page

The landing page was rebuilt around one idea per screen. Its centrepiece is
[`components/scroll-constellation.tsx`](components/scroll-constellation.tsx): a
core hexagon that grows as the track scrolls past and then draws a spoke out to
each of the six pipeline stages in turn.

It is built without an animation library. The project has none, and adding a
build-time dependency to draw six lines would have been a poor trade — the
whole thing is CSS transforms plus a scroll read. Three properties are held
deliberately:

- Only `transform` and `opacity` animate, so frames stay on the compositor.
  Scroll reads are coalesced through `requestAnimationFrame` behind a passive
  listener.
- `prefers-reduced-motion` gets the **finished** diagram immediately and no
  scroll listener is attached at all — not a faster version of the animation.
  Verified: transition duration reads `0s`, and the stage counter reads `6 / 6`
  without scrolling.
- The six stages are server-rendered text and the diagram carries a plain
  `sr-only` ordered list, so the explanation survives with JavaScript off and in
  a screen reader.

Two centring bugs were found and fixed while building it, both only visible in a
real browser:

- Tailwind v4 emits `-translate-x-1/2` as the standalone `translate` property,
  which **composes with** `transform` rather than being overridden by it. The
  core carried both and so shifted half its own width off-centre, leaving the
  spokes converging on empty space. Measured before and after: offset `60,63px`
  → `0,0px`.
- The spokes ran to each satellite's centre, striking through its label. They
  now stop at the hexagon's edge, and labels sit on the outer side of the ring.

### What the page no longer claims

The previous landing page presented invented figures as protocol activity —
win rates, follower counts, dollars raised. None are carried over. The numbers
on the page now are ones the codebase can back: eight invariants, 22 MCP tools,
20 of them read-only. The page also states plainly that execution intent is
recorded but **live order routing is not wired**, because
`LIVE_EXECUTION_WIRED` in `lib/trading/desk.ts` is `false`.

`landing-surface-test.js` (27 assertions) fails if any invented metric returns,
if the not-wired disclosure disappears, or if a stage stops being
server-rendered.

### Fonts wired to Tailwind

`--font-sans` and `--font-mono` named `Geist`, which this project does not load.
Every `font-sans` and `font-mono` utility was falling back to a system face
while four vendored families sat unused behind hand-written `var(--font-*)`
styles. They now point at Inter and JetBrains Mono, with `--font-display` and
`--font-accent` for Outfit and Space Grotesk.

## Fonts

The four families are vendored in [`app/fonts`](app/fonts) and loaded with
`next/font/local`. They used to come from `next/font/google`, which fetches them
from `fonts.gstatic.com` **during the build** — four families meant four network
fetches per build, any of which could fail the whole thing with:

```
Module not found: Can't resolve '@vercel/turbopack-next/internal/font/google/font'
  at [next]/internal/font/google/<family>.module.css
next/font/google queries have exactly one entry
```

It fired on roughly one build in two, on a different family each time
(`jetbrains_mono`, `outfit`, `inter`), and took down GitHub Actions runs on two
PRs and a Vercel deployment on a third. The same commit would build on one
runner and fail on another, which is what identified it as a fetch rather than a
code fault.

Each file is the upstream **variable** font, latin subset — the same subset the
old `subsets: ['latin']` requested. One variable file covers every weight the
old config listed, so four files replace twelve static weights at about 143 KB
in total. The four CSS variables (`--font-inter`, `--font-jetbrains`,
`--font-outfit`, `--font-space-grotesk`) are unchanged, so nothing downstream
needed touching.

`fallback` is now set explicitly per family, because `next/font/local` does not
derive one the way the Google loader did.

All four are SIL Open Font License 1.1, and each family's own licence ships
beside it as `app/fonts/<Family>-OFL.txt`, verbatim, as the OFL requires.

One Google Fonts reference remains in the bundle: a dependency's embedded modal
loads `Inter Tight` from its own markup. That fetch happens in the browser at
runtime, not during the build, so it cannot fail a build and is out of scope
here.

## Stack

Next.js 16 · React 19 · Tailwind v4 · shadcn/ui · Solana devnet (Anchor) ·
Jupiter (mock) · Helius RPC · Telegram Bot API · MCP · Docker.
