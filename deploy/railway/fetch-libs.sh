#!/bin/sh
# Fetches contracts/lib (git submodules, recursively) at the commits the repo pins, for image builds whose
# checkout has no .git (Railway's GitHub source does not include submodules; .dockerignore drops
# contracts/lib so every build starts from the pinned commits). Keep the commits in sync with
# `git submodule status` when a submodule is bumped.
set -eu
mkdir -p "$(dirname "$0")/../../contracts/lib"
cd "$(dirname "$0")/../../contracts/lib"

fetch() { # path url commit
  rm -rf "$1"
  git clone -q --filter=blob:none --no-checkout "$2" "$1"
  git -C "$1" -c advice.detachedHead=false checkout -q "$3"
  git -C "$1" submodule update -q --init --recursive --filter=blob:none
  echo "contracts/lib/$1 at $3"
}

fetch forge-std https://github.com/foundry-rs/forge-std f3dae6e6ee381f25eb6a246f7da9b85c91a68219
fetch uniswap-hooks https://github.com/OpenZeppelin/uniswap-hooks acbd604c409a827f7f98c9517236da860c4fca1a
fetch hyper-evm-lib https://github.com/hyperliquid-dev/hyper-evm-lib 4eb7ab044d0a368e0c01ec5b38d5ea48a3e3b427
