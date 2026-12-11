# serverguys-checks-mcp

An MCP server that gives AI agents [ServerGuys Checks](https://checks.serverguys.us) as tools. Each call is paid in USDC on Base through [x402](https://www.x402.org/): no account, no API key, no subscription.

| Tool | Price | Answers |
|---|---|---|
| `vendor_risk` | $0.10 | Should I trust, email or pay this company's domain? |
| `cve_brief` | $0.05 | Which CVEs affect this exact product version, and are they exploited? |
| `contract_check` | $0.02 | Is this Base contract verified, upgradeable, owned by one wallet, paused? |
| `email_auth` | $0.02 | Is this domain's SPF, DMARC and DKIM set up right? |
| `domain_health` | $0.02 | DNS, DNSSEC, TLS certificate and HTTPS status |
| `ip_intel` | $0.01 | Network, reverse DNS and blocklist status of an IPv4 address |
| `list_checks` | free | Prices, wallet in use, and what this session has spent |

## Setup

1. Make a **new wallet just for this** and send it a few dollars of USDC on Base. Do not use a wallet that holds anything else.
2. Add the server to your MCP client with that wallet's private key.

Claude Code:

```sh
claude mcp add serverguys-checks -e X402_PRIVATE_KEY=0xYOUR_KEY -- npx -y serverguys-checks-mcp
```

Claude Desktop, Cursor and other clients (`mcpServers` JSON):

```json
{
  "mcpServers": {
    "serverguys-checks": {
      "command": "npx",
      "args": ["-y", "serverguys-checks-mcp"],
      "env": { "X402_PRIVATE_KEY": "0xYOUR_KEY", "MAX_USD_PER_SESSION": "1.00" }
    }
  }
}
```

## Spending limits

The server only signs a payment when all of these hold. The checks run inside the x402 client right before signing, so the terms cannot change between the check and the payment.

- The payment goes to the ServerGuys address `0x8d48BcbBf659d3c4Ab1F0Be57188f9CD5183F011`, in USDC, on Base.
- The amount is no more than the tool's listed price and no more than `MAX_USD_PER_CALL` (default `0.10`).
- The session total stays within `MAX_USD_PER_SESSION` (default `1.00`). Restart the server to reset it.

Bad input, unknown products and server errors are not charged.

| Variable | Default | Meaning |
|---|---|---|
| `X402_PRIVATE_KEY` | none | Private key of the paying wallet (required for paid tools) |
| `MAX_USD_PER_CALL` | `0.10` | Largest single payment allowed |
| `MAX_USD_PER_SESSION` | `1.00` | Total allowed until the server restarts |

## Testing on Base Sepolia

Set `X402_NETWORK=eip155:84532`, `SERVERGUYS_CHECKS_URL` to a testnet deployment and `SERVERGUYS_PAY_TO` to its address. `test/smoke.mjs` runs the full check list against one.

## Build from source

```sh
npm ci && npm run build
node dist/index.js
```

This repository holds the MCP client only. The checks themselves run at https://checks.serverguys.us (machine-readable list: https://checks.serverguys.us/openapi.json).

## Contact

ServerGuys Labs, sales@serverguys.us. Bugs: open an issue.

## License

MIT
