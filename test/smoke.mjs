// End-to-end smoke test of the MCP server over stdio, TESTNET ONLY.
// Needs: a testnet Worker at TEST_URL and TEST_BUYER_KEY (a Base Sepolia wallet with test USDC).
//   TEST_URL=http://localhost:8798 TEST_PAY_TO=0x... TEST_BUYER_KEY=0x... node test/smoke.mjs
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { TEST_URL, TEST_PAY_TO, TEST_BUYER_KEY } = process.env;
if (!TEST_URL || !TEST_PAY_TO || !TEST_BUYER_KEY) { console.error("set TEST_URL, TEST_PAY_TO, TEST_BUYER_KEY"); process.exit(2); }

async function start(extra = {}) {
  const env = { PATH: process.env.PATH, X402_NETWORK: "eip155:84532", SERVERGUYS_CHECKS_URL: TEST_URL,
    SERVERGUYS_PAY_TO: TEST_PAY_TO, X402_PRIVATE_KEY: TEST_BUYER_KEY, ...extra };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const client = new Client({ name: "smoke", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env, stderr: "ignore" }));
  return client;
}
const first = (r) => (r.content?.[0]?.text ?? "").replace(/\s+/g, " ");
let fails = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " | " + detail : ""}`); if (!ok) fails++; };

// 1-5: normal server, session budget $0.05
let c = await start({ MAX_USD_PER_SESSION: "0.05" });
const tools = (await c.listTools()).tools.map((t) => t.name).sort();
check("12 tools listed", tools.length === 12, tools.join(","));
const list = JSON.parse(first(await c.callTool({ name: "list_checks", arguments: {} })));
check("list_checks free, shows prices", list.checks.length === 11 && list.spentUsd === 0, `wallet ${list.wallet}`);
let r = await c.callTool({ name: "ip_intel", arguments: { ip: "8.8.8.8" } });
check("ip_intel paid on testnet", !r.isError && /Paid \$0\.01 USDC .* tx 0x[0-9a-f]{64}/.test(first(r)), first(r).slice(-160));
r = await c.callTool({ name: "ip_intel", arguments: { ip: "not-an-ip" } });
check("bad input rejected before paying", r.isError === true, first(r).slice(0, 120));
r = await c.callTool({ name: "cve_brief", arguments: { vendor: "fortinet" } });
check("incomplete cve_brief rejected, no charge", r.isError === true && /Give either cve/.test(first(r)));
r = await c.callTool({ name: "vendor_risk", arguments: { domain: "example.com" } });
check("session budget enforced ($0.10 > $0.04 left)", r.isError === true && /session budget/.test(first(r)), first(r).slice(0, 120));
r = await c.callTool({ name: "email_auth", arguments: { domain: "example.com" } });
check("email_auth paid within budget", !r.isError && /Paid \$0\.02/.test(first(r)), first(r).slice(-120));
const after = JSON.parse(first(await c.callTool({ name: "list_checks", arguments: {} })));
check("session total tracked", Math.abs(after.spentUsd - 0.03) < 1e-9 && after.receipts.length === 2, `spent ${after.spentUsd}`);
await c.close();

// The five quick checks, each paid at its exact price (dns_lookup is the $0.005 one).
c = await start({ MAX_USD_PER_SESSION: "0.10" });
for (const [name, args, price] of [["package_check", { ecosystem: "npm", name: "lodash", version: "4.17.15" }, "0.01"], ["http_headers", { domain: "github.com" }, "0.01"],
  ["crawler_access", { domain: "nytimes.com" }, "0.01"], ["whois", { domain: "example.com" }, "0.01"], ["dns_lookup", { domain: "example.com", types: "A,MX" }, "0.005"]]) {
  r = await c.callTool({ name, arguments: args });
  check(`${name} paid $${price}`, !r.isError && first(r).includes(`Paid $${price} USDC`), first(r).slice(-150));
}
r = await c.callTool({ name: "package_check", arguments: { ecosystem: "npm", name: "zz-nope-91823-zz" } });
check("unknown package not charged", r.isError === true && /Not charged/.test(first(r)), first(r).slice(0, 120));
await c.close();

// 6: wrong pinned payee -> the policy refuses to sign
c = await start({ SERVERGUYS_PAY_TO: "0x000000000000000000000000000000000000dEaD" });
r = await c.callTool({ name: "ip_intel", arguments: { ip: "1.1.1.1" } });
check("refuses to pay an unexpected address", r.isError === true && /Not charged/.test(first(r)), first(r).slice(0, 160));
await c.close();

// 7: per-call cap below the price
c = await start({ MAX_USD_PER_CALL: "0.01" });
r = await c.callTool({ name: "domain_health", arguments: { domain: "example.com" } });
check("per-call cap enforced", r.isError === true && /MAX_USD_PER_CALL/.test(first(r)));
await c.close();

// 8: no wallet configured
c = await start({ X402_PRIVATE_KEY: undefined });
r = await c.callTool({ name: "ip_intel", arguments: { ip: "1.1.1.1" } });
check("no wallet -> setup message", r.isError === true && /X402_PRIVATE_KEY/.test(first(r)));
await c.close();

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
