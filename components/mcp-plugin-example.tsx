"use client"

import { useState } from "react"

/**
 * Copy-paste example for adding the protocol to an MCP client.
 *
 * Every value here is taken from the repository rather than invented: the HTTP
 * endpoint is DONATE_MCP_HTTP_URL from .env.example, the stdio command is the
 * `start` script in services/mcp-server/package.json, and the TradingView URL
 * is TRADINGVIEW_MCP_URL. A config example that does not actually start the
 * server is worse than none, because it fails after the reader has already
 * edited their client config.
 */

const HTTP_CONFIG = `{
  "mcpServers": {
    "donate-protocol": {
      "url": "http://localhost:8787/mcp"
    }
  }
}`

const STDIO_CONFIG = `{
  "mcpServers": {
    "donate-protocol": {
      "command": "pnpm",
      "args": ["--dir", "services/mcp-server", "start"]
    }
  }
}`

const START_CMD = "pnpm --dir services/mcp-server start:http"

function CopyBlock({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard is blocked over plain http in some browsers. The code is
      // selectable either way, so this fails quietly rather than showing an
      // error the reader cannot act on.
      setCopied(false)
    }
  }

  return (
    <div className="rounded-xl border border-teal-500/15 bg-black/40">
      <div className="flex items-center justify-between border-b border-teal-500/10 px-4 py-2">
        <span
          className="text-[0.65rem] uppercase tracking-widest text-slate-500"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          {label}
        </span>
        <button
          type="button"
          onClick={copy}
          className="rounded-md border border-teal-500/25 px-2.5 py-1 text-[0.65rem] font-semibold uppercase tracking-widest text-teal-300 transition-colors hover:bg-teal-500/10"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 py-3">
        <code
          className="text-xs leading-relaxed text-teal-200"
          style={{ fontFamily: "var(--font-jetbrains), monospace" }}
        >
          {code}
        </code>
      </pre>
    </div>
  )
}

export function McpPluginExample() {
  return (
    <section
      aria-labelledby="mcp-example-heading"
      className="rounded-2xl border border-teal-500/15 bg-[#0b1220] p-8"
    >
      <h2
        id="mcp-example-heading"
        className="text-xl font-semibold tracking-tight text-white"
      >
        Add it to your terminal in three steps
      </h2>
      <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-400">
        Any MCP-speaking client works — a desktop agent, an IDE, your own
        script. Twenty of the twenty-two tools are read-only; the two that write
        are the ones that record a pledge.
      </p>

      <ol className="mt-8 flex flex-col gap-8">
        <li>
          <h3 className="text-sm font-semibold text-white">
            <span className="text-teal-400">01</span> &nbsp;Start the server
          </h3>
          <p className="mt-2 text-sm text-slate-400">
            Listens on port 8787 and prints the endpoint when it is up.
          </p>
          <div className="mt-3">
            <CopyBlock label="shell" code={START_CMD} />
          </div>
        </li>

        <li>
          <h3 className="text-sm font-semibold text-white">
            <span className="text-teal-400">02</span> &nbsp;Point your client at it
          </h3>
          <p className="mt-2 text-sm text-slate-400">
            Drop this into your client&apos;s MCP config. Use the HTTP form if
            the server is already running; use stdio if you would rather the
            client start and stop it for you.
          </p>
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <CopyBlock label="http transport" code={HTTP_CONFIG} />
            <CopyBlock label="stdio transport" code={STDIO_CONFIG} />
          </div>
        </li>

        <li>
          <h3 className="text-sm font-semibold text-white">
            <span className="text-teal-400">03</span> &nbsp;Connect TradingView
          </h3>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
            TradingView connects over its own official MCP endpoint using OAuth,
            from the Connect page. Nothing here asks for, stores or proxies your
            TradingView password, and there is no scraping layer behind it. Its
            alerts arrive as one market input among several — they pass the risk
            engine before they become an execution intent, and never reach an
            exchange directly.
          </p>
          <div className="mt-3">
            <CopyBlock
              label="tradingview official endpoint"
              code="https://mcp.tradingview.com/mcp"
            />
          </div>
        </li>
      </ol>
    </section>
  )
}
