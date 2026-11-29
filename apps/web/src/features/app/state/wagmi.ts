import { createConfig, http, injected } from "wagmi";
import { hyperEvm, hyperEvmTestnet, withLocalDevnet } from "@counterbook/sdk";

/**
 * Wallets that HyperEVM users run (Rabby, MetaMask, ...) announce themselves over EIP-6963;
 * `multiInjectedProviderDiscovery` turns each announcement into a connector. The bare
 * `injected()` connector covers wallets that only set `window.ethereum`.
 * No WalletConnect: there is no project id, and the users this serves are on desktop extensions.
 * `withLocalDevnet` returns each chain unchanged unless the dev-only local devnet overrides are on
 * (then the devnet's chain points at the local RPC, for reads and for wallet_addEthereumChain).
 */
const testnet = withLocalDevnet(hyperEvmTestnet);
const mainnet = withLocalDevnet(hyperEvm);

export const wagmiConfig = createConfig({
  chains: [testnet, mainnet],
  connectors: [injected({ shimDisconnect: true })],
  multiInjectedProviderDiscovery: true,
  ssr: true,
  transports: {
    [testnet.id]: http(undefined, { batch: { wait: 16 } }),
    [mainnet.id]: http(undefined, { batch: { wait: 16 } }),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
