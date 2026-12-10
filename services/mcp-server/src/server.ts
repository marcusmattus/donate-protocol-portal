import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { registerTools } from "./tools.js"
import { registerRulesAndRailsTools } from "./tools-rules.js"
import { registerResources } from "./resources.js"
import { registerPrompts } from "./prompts.js"

export const SERVER_INFO = {
  name: "donate-protocol",
  version: "0.2.0",
} as const

/**
 * Builds a fully-configured Donate Protocol MCP server instance.
 * Transport-agnostic: connect it to stdio (CLI agents, Claude Desktop)
 * or streamable HTTP (remote agents) at the call site.
 */
export function createServer(): McpServer {
  const server = new McpServer(SERVER_INFO, {
    capabilities: {
      tools: {},
      resources: {},
      prompts: {},
      logging: {},
    },
    instructions:
      "Donate Protocol agent surface. Use the discovery tools (list_charities, list_strategies) " +
      "to ground context, get_trading_donation_rules to learn what is permitted before proposing " +
      "anything, list_donation_rails and compare_donation_rails to choose how to give, quote_trade " +
      "and compare_trade_venues to price execution, the pipeline tools (check_risk, simulate_signal, " +
      "route_donation) to act on signals, and the donate:// resources for bulk context. " +
      "All Solana interactions are devnet simulations — no real funds move.",
  })

  registerTools(server)
  registerRulesAndRailsTools(server)
  registerResources(server)
  registerPrompts(server)

  return server
}
