import { createConfig, http, injected } from "wagmi";
import { hyperEvm, hyperEvmTestnet } from "@counterbook/sdk";

/**
 * Wallets that HyperEVM users run (Rabby, MetaMask, ...) announce themselves over EIP-6963;
 * `multiInjectedProviderDiscovery` turns each announcement into a connector. The bare
 * `injected()` connector covers wallets that only set `window.ethereum`.
 * No WalletConnect: there is no project id, and the users this serves are on desktop extensions.
 */
export const wagmiConfig = createConfig({
  chains: [hyperEvmTestnet, hyperEvm],
  connectors: [injected({ shimDisconnect: true })],
  multiInjectedProviderDiscovery: true,
  ssr: true,
  transports: {
    [hyperEvmTestnet.id]: http(undefined, { batch: { wait: 16 } }),
    [hyperEvm.id]: http(undefined, { batch: { wait: 16 } }),
  },
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
