# Hosted, read-only Counterbook devnet: the local devnet (tools/local-devnet) baked into an image.
#
#   build   Foundry + Node 22 + pnpm 10; contracts/lib fetched at the pinned submodule commits; `pnpm devnet --bake`
#           builds the contracts, deploys and seeds them on anvil (chain 999) exactly like `pnpm devnet --fresh`,
#           and dumps the chain; `next build` then inlines that deployment record with NEXT_PUBLIC_DEVNET_HOSTED=1.
#   run     tools/local-devnet/hosted.mjs: anvil --load-state, the price mirror and simulated HyperCore,
#           next start, the scripted walkthrough on a loop, and the read-only gateway on $PORT (the only
#           public port).
#
# Railway builds it from the repo root. Service settings (project counterbook-devnet, service devnet): variable
# RAILWAY_DOCKERFILE_PATH=deploy/railway/Dockerfile, PORT=8080, healthcheck /healthz (300 s), restart ALWAYS.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git procps \
 && rm -rf /var/lib/apt/lists/*

# Foundry from the official installer, pinned.
ENV PATH=/root/.foundry/bin:$PATH
RUN curl -fsSL https://foundry.paradigm.xyz | bash \
 && (foundryup --install v1.9.0 || foundryup --install 1.9.0) \
 && forge --version && anvil --version

RUN npm install -g pnpm@10.34.9

WORKDIR /app

# Submodules (Railway's GitHub checkout does not include them).
COPY deploy/railway/fetch-libs.sh deploy/railway/fetch-libs.sh
RUN sh deploy/railway/fetch-libs.sh

COPY . .
RUN pnpm install --frozen-lockfile

ENV NEXT_TELEMETRY_DISABLED=1

# Build the contracts, deploy and seed them on anvil, dump the chain (tools/local-devnet/.state/baked).
# Reads the live mainnet HYPE/USDC market for the pool's initial price, as pnpm devnet does.
RUN pnpm devnet --bake

# The app, with the baked deployment inlined. The browser reads the chain and HyperCore through the
# gateway's same-origin /rpc and /hl/info, so the build does not depend on the public host name.
RUN NEXT_PUBLIC_LOCAL_DEVNET=1 \
    NEXT_PUBLIC_DEVNET_HOSTED=1 \
    NEXT_PUBLIC_RPC_URL_999=/rpc \
    NEXT_PUBLIC_HL_INFO_URL_999=/hl/info \
    NEXT_PUBLIC_LOCAL_DEVNET_DEPLOYMENT="$(cat tools/local-devnet/.state/baked/local.json)" \
    pnpm --filter web build

ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "--experimental-transform-types", "--no-warnings", "--import", "./tools/local-devnet/lib/register.mjs", "tools/local-devnet/hosted.mjs"]
