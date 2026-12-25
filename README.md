# serverguys-checks-mcp

MCP tools that check domains, email setup, websites, DNS, IP addresses, software packages and Base contracts. Run by [ServerGuys](https://serverguys.us), an IT company in Houston.

There are two ways to use them.

## Free: the hosted connector

Add this link to Claude, ChatGPT or any MCP client that supports remote servers. There is no account or key.

```
https://checks.serverguys.us/mcp
```

Claude Code:

```sh
claude mcp add --transport http serverguys-checks https://checks.serverguys.us/mcp
```

You get 10 checks a day. People using Claude or ChatGPT also share a daily pool for that assistant, so it can run out early. Setup steps for each app are at [checks.serverguys.us](https://checks.serverguys.us/#connect).

## Paid: this npm package

For agents with their own wallet. All 11 checks, with no daily limit, each paid in USDC on Base through [x402](https://www.x402.org/).

| Tool | Package price | Hosted connector | Answers |
|---|---|---|---|
| `email_auth` | $0.02 | free | Is this domain's SPF, DMARC and DKIM set up right? |
| `domain_health` | $0.02 | free | Nameservers, DNSSEC, TLS certificate and HTTPS status |
| `http_headers` | $0.01 | free | Is this website missing security headers? |
| `whois` | $0.01 | free | Who is the registrar, how old is the domain, when does it expire? |
| `dns_lookup` | $0.005 | free | What are the live DNS records? |
| `crawler_access` | $0.01 | free | Which AI and search crawlers may read this site? |
| `package_check` | $0.01 | free | Is this npm or PyPI package version safe to install? |
| `ip_intel` | $0.01 | free | Network, reverse DNS and blocklist status of an IPv4 address |
| `contract_check` | $0.02 | free | Is this Base contract verified, upgradeable, owned by one wallet, paused? |
| `vendor_risk` | $0.10 | not included | Should I trust, email or pay this company's domain? |
| `cve_brief` | $0.05 | not included | Which CVEs affect this exact product version, and are they exploited? |
| `list_checks` | free | free | Prices and limits |

### Setup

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

This repository holds the npm package only. The checks themselves run at https://checks.serverguys.us (machine-readable list: https://checks.serverguys.us/openapi.json).

## Contact

ServerGuys Labs, sales@serverguys.us. Bugs: open an issue.

## License

MIT
