// In-process smoke test for the Donate Protocol MCP server.
// Connects a client to the server over an in-memory transport and exercises
// tools, resources, and prompts. Run: pnpm smoke
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createServer } from "../src/server.js"
import { TOOL_NAMES, toolsThatWrite } from "@/lib/mcp/catalog"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
  process.stdout.write(`  ✓ ${msg}\n`)
}

async function main() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const server = createServer()
  const client = new Client({ name: "smoke", version: "0.0.0" })

  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  process.stdout.write("connected\n")

  const tools = await client.listTools()
  assert(tools.tools.length >= 10, `lists ${tools.tools.length} tools`)
  assert(tools.tools.some((t) => t.name === "simulate_signal"), "exposes simulate_signal")

  const charities = await client.callTool({ name: "list_charities", arguments: { category: "climate", sort: "raised" } })
  const cText = (charities.content as any)[0].text as string
  assert(cText.includes("Solar Future Foundation"), "list_charities returns climate charities")

  const sim = await client.callTool({
    name: "simulate_signal",
    arguments: { symbol: "SOLUSDT", side: "BUY", price: 181.2, size: 50, strategyId: "momentum-alpha", charityId: "solar-future" },
  })
  const simText = (sim.content as any)[0].text as string
  assert(simText.includes("trigger_donation"), "simulate_signal runs full pipeline")
  assert(simText.includes("Solar Future Foundation"), "simulate_signal routes to chosen charity")

  const donate = await client.callTool({ name: "route_donation", arguments: { charityId: "kids-first", amount: 42 } })
  const donateText = (donate.content as any)[0].text as string
  assert(donateText.includes("explorer.solana.com"), "route_donation returns explorer link")


  // ── Catalog drift ────────────────────────────────────────────────
  // The web app publishes `lib/mcp/catalog.ts` from /api/mcp as a discovery
  // document. Checked in both directions: a tool registered here without a
  // catalog entry would be invisible to agents, and a catalog entry with no
  // tool behind it would have them plan against something that is not there.
  const registered = new Set(tools.tools.map((t) => t.name))
  const missingFromServer = TOOL_NAMES.filter((n) => !registered.has(n))
  assert(
    missingFromServer.length === 0,
    `every catalogued tool is registered${missingFromServer.length ? ` (missing: ${missingFromServer.join(", ")})` : ""}`,
  )
  const missingFromCatalog = [...registered].filter((n) => !TOOL_NAMES.includes(n))
  assert(
    missingFromCatalog.length === 0,
    `every registered tool is catalogued${missingFromCatalog.length ? ` (missing: ${missingFromCatalog.join(", ")})` : ""}`,
  )
  assert(
    toolsThatWrite().every((t) => t.writes !== "funds"),
    "no tool claims it can move funds",
  )

  // ── Rules ────────────────────────────────────────────────────────
  const rules = await client.callTool({ name: "get_trading_donation_rules", arguments: {} })
  const rulesText = (rules.content as any)[0].text as string
  assert(rulesText.includes("managed_principal_never_donated"), "get_trading_donation_rules states the principal invariant")
  assert(rulesText.includes('"liveExecutionWired": false'), "get_trading_donation_rules does not claim live execution")

  const blocked = await client.callTool({
    name: "check_donation_rules",
    arguments: { railId: "exchange_withdraw", amountUsd: 100, charityId: "solar-future" },
  })
  const blockedText = (blocked.content as any)[0].text as string
  assert(blockedText.includes('"decision": "block"'), "check_donation_rules refuses a rail the default policy has not enabled")
  assert(blockedText.includes("rail_not_enabled"), "check_donation_rules names the rule it refused on")

  const allowed = await client.callTool({
    name: "check_donation_rules",
    arguments: { railId: "wallet_direct", amountUsd: 100, charityId: "solar-future" },
  })
  assert(
    ((allowed.content as any)[0].text as string).includes('"decision": "allow"'),
    "check_donation_rules allows an enabled rail to a verified charity",
  )

  const clamped = await client.callTool({
    name: "check_donation_rules",
    arguments: { railId: "wallet_direct", amountUsd: 10, charityId: "solar-future", policy: { donationRatePct: 500 } },
  })
  assert(
    ((clamped.content as any)[0].text as string).includes("policyCorrections"),
    "check_donation_rules reports a clamped policy override",
  )

  const tradeRules = await client.callTool({
    name: "check_trade_rules",
    arguments: { kind: "defi_swap", notionalUsd: 50_000, slippageBps: 20, requestedVenue: "live" },
  })
  const tradeRulesText = (tradeRules.content as any)[0].text as string
  assert(tradeRulesText.includes('"venue": "paper"'), "check_trade_rules forces paper without live trading enabled")
  assert(tradeRulesText.includes("paper_first"), "check_trade_rules names the paper_first invariant")

  const alert = await client.callTool({
    name: "check_trade_rules",
    arguments: { kind: "defi_swap", notionalUsd: 100, slippageBps: 10, origin: "tradingview_alert" },
  })
  assert(
    ((alert.content as any)[0].text as string).includes("no_direct_alert_execution"),
    "check_trade_rules blocks an un-assessed alert",
  )

  // ── Donation rails ───────────────────────────────────────────────
  const railsList = await client.callTool({ name: "list_donation_rails", arguments: {} })
  const railsText = (railsList.content as any)[0].text as string
  for (const rail of ["wallet_direct", "yield_stream", "trade_skim", "exchange_withdraw", "recurring_dca"]) {
    assert(railsText.includes(rail), `list_donation_rails exposes ${rail}`)
  }

  const railQuote = await client.callTool({
    name: "quote_donation",
    arguments: { railId: "exchange_withdraw", grossUsd: 10, exchangeId: "coinbase" },
  })
  assert(
    ((railQuote.content as any)[0].text as string).includes("warning"),
    "quote_donation warns when fees eat a small gift",
  )

  const railCompare = await client.callTool({ name: "compare_donation_rails", arguments: { grossUsd: 250 } })
  assert(
    ((railCompare.content as any)[0].text as string).includes("netToCharityUsd"),
    "compare_donation_rails ranks by net to charity",
  )

  // ── Trade desk ───────────────────────────────────────────────────
  const tradeQuote = await client.callTool({
    name: "quote_trade",
    arguments: { kind: "cex_spot", marketId: "SOL/USDC", side: "BUY", notionalUsd: 5_000, exchangeId: "kraken" },
  })
  assert(
    ((tradeQuote.content as any)[0].text as string).includes("totalCostBps"),
    "quote_trade prices an exchange spot order",
  )

  const noExchange = await client.callTool({
    name: "quote_trade",
    arguments: { kind: "cex_spot", marketId: "SOL/USDC", side: "BUY", notionalUsd: 100 },
  })
  assert(noExchange.isError === true, "quote_trade refuses a cex quote with no exchange rather than defaulting")

  const venues = await client.callTool({
    name: "compare_trade_venues",
    arguments: { marketId: "SOL/USDC", side: "BUY", notionalUsd: 2_000_000 },
  })
  assert(
    ((venues.content as any)[0].text as string).includes("comparison"),
    "compare_trade_venues prices on-chain against every exchange",
  )

  const exchanges = await client.callTool({ name: "list_exchanges", arguments: {} })
  assert(
    ((exchanges.content as any)[0].text as string).includes("canValidate"),
    "list_exchanges says which credentials can be checked",
  )

  const resources = await client.listResources()
  assert(resources.resources.some((r) => r.uri === "donate://charities"), "exposes charity-registry resource")
  const read = await client.readResource({ uri: "donate://charity/open-water" })
  assert(String((read.contents[0] as { text?: string }).text).includes("Open Water Relief"), "reads parameterized charity resource")

  const prompts = await client.listPrompts()
  assert(prompts.prompts.some((p) => p.name === "process_signal"), "exposes process_signal prompt")
  const prompt = await client.getPrompt({ name: "recommend_charity", arguments: { cause: "clean water" } })
  assert(prompt.messages.length > 0, "recommend_charity prompt renders messages")

  await client.close()
  await server.close()
  process.stdout.write("\nALL SMOKE CHECKS PASSED\n")
}

main().catch((err) => {
  process.stderr.write(`SMOKE FAILED: ${err instanceof Error ? err.stack : String(err)}\n`)
  process.exit(1)
})
