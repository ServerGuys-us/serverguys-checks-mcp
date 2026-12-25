#!/usr/bin/env node
/**
 * serverguys-checks-mcp: an MCP server that gives AI agents ServerGuys Checks as tools,
 * paid per call in USDC on Base through x402 (https://checks.serverguys.us).
 *
 * The buyer brings their own wallet (X402_PRIVATE_KEY). Safety rails, all enforced inside the
 * x402 client right before it signs, so the terms cannot change between check and payment:
 *   - pays only the ServerGuys address, only USDC, only on the configured network
 *   - never more than the tool's listed price, and never more than MAX_USD_PER_CALL
 *   - stops when the session total would pass MAX_USD_PER_SESSION
 * Bad input and server errors are not charged (the API cancels settlement on any error).
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const VERSION = "0.2.0";
const NETWORKS: Record<string, { name: string; usdc: string; payTo: string; base: string }> = {
  "eip155:8453": { name: "Base", usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    payTo: "0x8d48bcbbf659d3c4ab1f0be57188f9cd5183f011", base: "https://checks.serverguys.us" },
  "eip155:84532": { name: "Base Sepolia (testnet)", usdc: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    payTo: "", base: "" }, // testnet: set SERVERGUYS_CHECKS_URL and SERVERGUYS_PAY_TO
};

const env = process.env;
const network = env.X402_NETWORK ?? "eip155:8453";
const net = NETWORKS[network];
if (!net) { console.error(`serverguys-checks-mcp: unsupported X402_NETWORK ${network}`); process.exit(2); }
const baseUrl = (env.SERVERGUYS_CHECKS_URL ?? net.base).replace(/\/$/, "");
const payTo = (env.SERVERGUYS_PAY_TO ?? net.payTo).toLowerCase();
if (!baseUrl || !/^0x[0-9a-f]{40}$/.test(payTo)) {
  console.error("serverguys-checks-mcp: on testnet set SERVERGUYS_CHECKS_URL and SERVERGUYS_PAY_TO"); process.exit(2);
}
const usd = (v: string | undefined, d: number) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const maxPerCall = Math.round(usd(env.MAX_USD_PER_CALL, 0.10) * 1e6);
const maxPerSession = Math.round(usd(env.MAX_USD_PER_SESSION, 1.00) * 1e6);

const key = env.X402_PRIVATE_KEY?.trim();
const account = key && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key as `0x${string}`) : null;

// Session spend, in USDC atomic units (6 decimals). `reserved` covers calls in flight.
let spent = 0, reserved = 0;
const receipts: { tool: string; usd: number; tx: string; at: string }[] = [];

type Check = { tool: string; path: string; priceAtomic: number; title: string; description: string;
  input: z.ZodRawShape; query: (a: any) => Record<string, string> };

const domain = z.string().min(3).max(253).describe("Domain name, e.g. example.com (no http://, no path)");
const CHECKS: Check[] = [
  { tool: "vendor_risk", path: "/v1/vendor-risk", priceAtomic: 100000, title: "Vendor risk brief ($0.10)",
    description: "Should I trust, email or pay this company? Risk brief for a vendor's domain: domain age and registry holds (RDAP/WHOIS), SPF/DMARC/DKIM, DNS, DNSSEC, TLS, website-IP blocklists, security.txt. Returns low/medium/high, a 0-100 score, a summary and findings. Public email providers (gmail.com etc.) return FREE_MAIL_PROVIDER. Costs $0.10 USDC.",
    input: { domain }, query: (a) => ({ domain: a.domain }) },
  { tool: "cve_brief", path: "/v1/cve-brief", priceAtomic: 50000, title: "CVE brief ($0.05)",
    description: "Vulnerability brief from NVD, CISA KEV and FIRST EPSS. Give EITHER cve (1-3 IDs, comma-separated) OR vendor+product+version to list which CVEs affect that exact version, which are exploited in the wild, and the version to upgrade to. Costs $0.05 USDC.",
    input: { cve: z.string().optional().describe("CVE ID(s), e.g. CVE-2024-3400 or 'CVE-2021-44228,CVE-2024-3400'"),
      vendor: z.string().optional().describe("NVD vendor name, e.g. fortinet"), product: z.string().optional().describe("NVD product name, e.g. fortios"),
      version: z.string().optional().describe("Exact version, e.g. 7.2.4") },
    query: (a): Record<string, string> => a.cve ? { cve: String(a.cve) } : { vendor: a.vendor ?? "", product: a.product ?? "", version: a.version ?? "" } },
  { tool: "contract_check", path: "/v1/contract-check", priceAtomic: 20000, title: "Base smart contract check ($0.02)",
    description: "Facts about a contract or wallet on Base before you approve or pay it: verified source (Sourcify), upgradeable proxy and who controls it, owner and whether it is a single wallet, paused state, ERC-20 details. 0-100 score and findings. Costs $0.02 USDC.",
    input: { address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).describe("Address on Base, 0x + 40 hex") }, query: (a) => ({ address: a.address }) },
  { tool: "email_auth", path: "/v1/email-auth", priceAtomic: 20000, title: "Email authentication audit ($0.02)",
    description: "Email authentication audit for a domain: SPF (with the 10-lookup limit), DMARC, DKIM, MX, MTA-STS, TLS-RPT, BIMI. 0-100 score and findings with fixes. Costs $0.02 USDC.",
    input: { domain }, query: (a) => ({ domain: a.domain }) },
  { tool: "domain_health", path: "/v1/domain-health", priceAtomic: 20000, title: "Domain health check ($0.02)",
    description: "Domain health: nameservers, DNSSEC, CAA, newest TLS certificate and days to expiry, HTTPS reachability and HSTS. 0-100 score and findings with fixes. Costs $0.02 USDC.",
    input: { domain }, query: (a) => ({ domain: a.domain }) },
  { tool: "ip_intel", path: "/v1/ip-intel", priceAtomic: 10000, title: "IP intel ($0.01)",
    description: "IPv4 intel for mail and security: ASN, network, country, reverse DNS with forward confirmation, and status on 6 DNS blocklists. 0-100 score and findings. Costs $0.01 USDC.",
    input: { ip: z.string().regex(/^\d{1,3}(\.\d{1,3}){3}$/).describe("Public IPv4 address") }, query: (a) => ({ ip: a.ip }) },
  { tool: "package_check", path: "/v1/package-check", priceAtomic: 10000, title: "npm or PyPI package check ($0.01)",
    description: "Is this npm or PyPI package safe to install? Known vulnerabilities for the exact version and the version that fixes them, malicious-package reports, deprecation, age and install scripts. Returns ok, review or block. Costs $0.01 USDC.",
    input: { ecosystem: z.enum(["npm", "pypi"]), name: z.string().min(1).max(214).describe("Package name, e.g. lodash or @types/node"),
      version: z.string().optional().describe("Exact version; default is the latest") },
    query: (a): Record<string, string> => ({ ecosystem: a.ecosystem, name: a.name, ...(a.version ? { version: a.version } : {}) }) },
  { tool: "http_headers", path: "/v1/http-headers", priceAtomic: 10000, title: "Website security headers ($0.01)",
    description: "Security headers of a website (HSTS, Content-Security-Policy, clickjacking, nosniff), cookie flags and HTTP to HTTPS redirects. 0-100 score and findings with fixes. Costs $0.01 USDC.",
    input: { domain }, query: (a) => ({ domain: a.domain }) },
  { tool: "crawler_access", path: "/v1/crawler-access", priceAtomic: 10000, title: "AI and search crawler access ($0.01)",
    description: "Which of 14 AI and search crawlers (GPTBot, ClaudeBot, PerplexityBot, Googlebot and others) a website's robots.txt allows, the rule that decides, sitemaps and llms.txt. Costs $0.01 USDC.",
    input: { domain, path: z.string().optional().describe("Path to test, default /") },
    query: (a): Record<string, string> => ({ domain: a.domain, ...(a.path ? { path: a.path } : {}) }) },
  { tool: "whois", path: "/v1/whois", priceAtomic: 10000, title: "WHOIS lookup ($0.01)",
    description: "Domain registration: registered or not, registrar, creation and expiry dates, age and registry holds. No personal contact details. Costs $0.01 USDC.",
    input: { domain }, query: (a) => ({ domain: a.domain }) },
  { tool: "dns_lookup", path: "/v1/dns-lookup", priceAtomic: 5000, title: "DNS lookup ($0.005)",
    description: "Live DNS records for a domain: A, AAAA, CNAME, MX, TXT, NS, SOA, CAA and DS with TTLs, and whether the name exists. Costs $0.005 USDC.",
    input: { domain, types: z.string().optional().describe("Record types, comma separated, e.g. A,MX,TXT") },
    query: (a): Record<string, string> => ({ domain: a.domain, ...(a.types ? { types: a.types } : {}) }) },
];

const text = (s: string, isError = false) => ({ content: [{ type: "text" as const, text: s }], isError });
// Two decimals, or three when needed ($0.005): rounding would overstate the cap passed to the x402 client.
const fmt = (atomic: number) => `$${(atomic / 1e6).toFixed(atomic % 10000 ? 3 : 2)}`;

async function paidCall(c: Check, args: any) {
  const q = c.query(args);
  if (c.tool === "cve_brief" && !q.cve && !(q.vendor && q.product && q.version)) return text("Give either cve, or all of vendor, product and version.", true);
  if (!account) return text("Payments are not set up. Set X402_PRIVATE_KEY to the private key of a wallet that holds a few dollars of USDC on Base (use a dedicated wallet just for this).", true);
  const cap = Math.min(c.priceAtomic, maxPerCall);
  if (c.priceAtomic > maxPerCall) return text(`Refused: ${c.tool} costs ${fmt(c.priceAtomic)}, above MAX_USD_PER_CALL ${fmt(maxPerCall)}.`, true);
  if (spent + reserved + cap > maxPerSession) return text(`Refused: session budget reached (${fmt(spent)} spent of ${fmt(maxPerSession)} MAX_USD_PER_SESSION). Restart the server or raise the budget.`, true);

  const url = `${baseUrl}${c.path}?${new URLSearchParams(q)}`;

  // Policy runs inside the x402 client right before signing: only our payee, asset, network, and price cap.
  const policy = (_v: number, reqs: any[]) => reqs.filter((r) =>
    r.network === network && String(r.asset).toLowerCase() === net.usdc && String(r.payTo).toLowerCase() === payTo &&
    BigInt(r.amount ?? r.maxAmountRequired ?? "0") <= BigInt(cap));
  const pay = wrapFetchWithPaymentFromConfig(fetch, {
    schemes: [{ network: network as `${string}:${string}`, client: new ExactEvmScheme(account) }],
    policies: [policy], spendControls: { maxAmountPerPayment: fmt(cap) },
  });

  reserved += cap;
  try {
    let res: Response;
    try {
      res = await pay(url, { method: "GET", headers: { "user-agent": `serverguys-checks-mcp/${VERSION}` } });
    } catch (e: any) {
      return text(`Not charged. The payment was not made: ${e?.message ?? e}. (Check that the wallet has USDC on ${net.name}.)`, true);
    }
    const body = await res.text();
    const h = res.headers.get("PAYMENT-RESPONSE");
    const settle: any = h ? decodePaymentResponseHeader(h) : null;
    if (res.status !== 200) return text(`Not charged (HTTP ${res.status}): ${body.slice(0, 800)}`, true);
    if (settle?.success) {
      spent += cap;
      receipts.push({ tool: c.tool, usd: cap / 1e6, tx: settle.transaction, at: new Date().toISOString() });
    }
    const note = settle?.success ? `Paid ${fmt(cap)} USDC on ${net.name}, tx ${settle.transaction}. Session total ${fmt(spent)} of ${fmt(maxPerSession)}.` : "Payment status unknown.";
    return text(`${body}\n\n${note}`);
  } finally {
    reserved -= cap;
  }
}

const server = new McpServer({ name: "serverguys-checks", version: VERSION });

for (const c of CHECKS) {
  server.registerTool(c.tool, {
    title: c.title, description: c.description, inputSchema: c.input,
    annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
  }, async (args: any) => paidCall(c, args));
}

server.registerTool("list_checks", {
  title: "List checks and prices (free)",
  description: "Free. Lists every ServerGuys check, its price, the payment wallet in use, and how much this session has spent.",
  annotations: { readOnlyHint: true },
}, async () => text(JSON.stringify({
  service: baseUrl, network: net.name, payTo,
  wallet: account?.address ?? "not set (X402_PRIVATE_KEY)",
  limits: { maxPerCallUsd: maxPerCall / 1e6, maxPerSessionUsd: maxPerSession / 1e6 },
  spentUsd: spent / 1e6, receipts,
  checks: CHECKS.map((c) => ({ tool: c.tool, priceUsd: c.priceAtomic / 1e6, what: c.title })),
}, null, 2)));

await server.connect(new StdioServerTransport());
console.error(`serverguys-checks-mcp ${VERSION}: ${net.name}, ${baseUrl}, wallet ${account?.address ?? "NOT SET"}`);
