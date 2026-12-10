// Shared data access for the MCP server.
// Re-exports the demo dataset and Solana simulators from the monorepo lib,
// so the agent and the web app stay in lockstep on a single source of truth.

export {
  CHARITIES,
  STRATEGIES,
  DEMO_USERS,
  RECENT_SIGNALS,
  DONATIONS,
  CATEGORY_META,
  findCharity,
  findStrategy,
  formatUSD,
  shortWallet,
  timeAgo,
} from "../../../lib/demo-data"

export type {
  Charity,
  CharityCategory,
  Strategy,
  DemoUser,
  TradeSignal,
  DonationEvent,
} from "../../../lib/demo-data"

export {
  runRiskCheck,
  simulateTradeAndDonation,
  mockJupiterQuote,
  generateDemoTx,
} from "../../../lib/solana"

// Rules, rails and the trade desk. Same single-source-of-truth argument as
// above: an agent asking "what are the rules" must get the same object the web
// app enforces, not a copy that drifts.
export {
  DEFAULT_POLICY,
  INVARIANTS,
  POLICY_BOUNDS,
  donationSplit,
  evaluateDonation,
  evaluateTrade,
  normalizePolicy,
} from "../../../lib/rules/trading-donation"

export type {
  DonationSource,
  TradingDonationPolicy,
} from "../../../lib/rules/trading-donation"

export {
  CUSTODIAN_LABEL,
  DONATION_RAILS,
  EXCHANGE_WITHDRAWAL_FEE_USD,
  SETTLEMENT_LABEL,
  compareRails,
  findRail,
  quoteRail,
  railAvailability,
} from "../../../lib/donations/rails"

export type { RailId } from "../../../lib/donations/rails"

export {
  CEX_TAKER_FEE_BPS,
  LIVE_EXECUTION_WIRED,
  TRADE_MARKETS,
  compareVenues,
  findMarket,
  planTrade,
  quoteTrade,
} from "../../../lib/trading/desk"

export { EXCHANGES } from "../../../lib/exchanges/catalog"
