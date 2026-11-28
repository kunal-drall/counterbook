// Toggle HyperEVM big blocks for the deployer (needed to deploy contracts above the 3M-gas small-block limit).
// Usage: node big-blocks.mjs --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw [--mainnet] [--off]
// Docs: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture
import { ExchangeClient, HttpTransport } from "@nktkas/hyperliquid";
import { castWallet } from "./castWallet.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : undefined; };
const account = arg("--account") ?? "counterbook-testnet";
const passwordFile = arg("--password-file")?.replace(/^~/, process.env.HOME);
const isTestnet = !process.argv.includes("--mainnet");
const usingBigBlocks = !process.argv.includes("--off");

const wallet = castWallet({ account, passwordFile });
const transport = new HttpTransport({ isTestnet });
const client = new ExchangeClient({ transport, wallet });
console.log(`${isTestnet ? "testnet" : "mainnet"} ${wallet.address}: usingBigBlocks=${usingBigBlocks}`);
const res = await client.evmUserModify({ usingBigBlocks });
console.log(JSON.stringify(res));
