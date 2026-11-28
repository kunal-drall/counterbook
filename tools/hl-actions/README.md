# hl-actions

HyperCore L1 actions needed during deployment, signed with a Foundry keystore through `cast wallet sign --data`. The private key never enters Node.

```bash
npm install
# enable big blocks for the deployer (needed for contracts above the 3M-gas small-block limit)
node big-blocks.mjs --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw
# switch back to small blocks afterwards
node big-blocks.mjs --account counterbook-testnet --password-file ~/.foundry/counterbook-testnet.pw --off
```

Uses [@nktkas/hyperliquid](https://github.com/nktkas/hyperliquid) (`evmUserModify`). Kept outside the pnpm workspace on purpose.
