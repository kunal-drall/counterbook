#!/usr/bin/env python3
"""Fill `txs` and `deployBlock` of a deployment from forge's broadcast receipts.

Run after `forge script script/Deploy.s.sol:<DeployTestnet|DeployMainnet> ... --broadcast` landed:

    python3 -I script/record-deployment.py 998

Reads   contracts/broadcast/Deploy.s.sol/<chainId>/run-latest.json   (written by forge, with receipts)
Updates contracts/deployments/<chainId>.json and packages/sdk/src/deployments/<chainId>.json.
Refuses to write anything unless every transaction has a receipt, so a dry run can never be
recorded as a deployment. Later operational txs (Core activation, first order) can be added to the
SDK file's `txs` the same way: by hash, from a receipt.
"""
import json
import sys
from pathlib import Path

NAMES = {
    ("CREATE2", "PoolManager"): "deployPoolManager",
    ("CREATE2", "StateView"): "deployStateView",
    ("CREATE2", "VaultLib"): "deployVaultLib",
    ("CREATE2", "CounterbookHook"): "deployHook",
    ("CREATE2", "CounterbookVault"): "deployVault",
}


def name_for(tx):
    key = (tx.get("transactionType"), tx.get("contractName"))
    if key in NAMES:
        return NAMES[key]
    fn = tx.get("function") or ""
    if fn.startswith("wire("):
        return "wireHook"
    if fn.startswith("initialize("):
        return "initializePool"
    return None


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: record-deployment.py <chainId>")
    chain = sys.argv[1]
    root = Path(__file__).resolve().parent.parent
    run = root / "broadcast" / "Deploy.s.sol" / chain / "run-latest.json"
    data = json.loads(run.read_text())
    receipts = {r["transactionHash"].lower(): r for r in data.get("receipts", [])}
    txs, blocks = {}, []
    for tx in data["transactions"]:
        h = (tx.get("hash") or "").lower()
        r = receipts.get(h)
        if not h or r is None:
            sys.exit(f"no receipt for {tx.get('contractName') or tx.get('function')}: not a landed broadcast")
        if int(r.get("status", "0x0"), 16) != 1:
            sys.exit(f"transaction {h} failed on chain")
        blocks.append(int(r["blockNumber"], 16))
        n = name_for(tx)
        if n:
            txs[n] = tx["hash"]
    deploy_block = min(blocks)

    for path in (root / "deployments" / f"{chain}.json", root.parent / "packages" / "sdk" / "src" / "deployments" / f"{chain}.json"):
        doc = json.loads(path.read_text())
        if not isinstance(doc, dict):
            sys.exit(f"{path} has no deployment written by the deploy script")
        doc["txs"] = {**(doc.get("txs") or {}), **txs}
        doc["deployBlock"] = deploy_block
        path.write_text(json.dumps(doc, indent=2) + "\n")
        print(f"updated {path}")


if __name__ == "__main__":
    main()
