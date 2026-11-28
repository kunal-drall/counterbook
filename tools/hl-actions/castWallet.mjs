// An AbstractWallet for @nktkas/hyperliquid that signs EIP-712 typed data with a Foundry keystore
// by shelling out to `cast wallet sign --data --from-file`. The private key never enters this process.
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function castWallet({ account, passwordFile }) {
  const baseArgs = ["--account", account, ...(passwordFile ? ["--password-file", passwordFile] : [])];
  const address = execFileSync("cast", ["wallet", "address", ...baseArgs], { encoding: "utf8" }).trim();
  return {
    address,
    // ethers v6 signer shape, which @nktkas/hyperliquid accepts as an AbstractWallet
    async getAddress() { return address; },
    provider: null,
    async signTypedData(domain, types, value) {
      const [primaryType] = Object.keys(types).filter((t) => t !== "EIP712Domain");
      const domainFields = [
        ["name", "string"], ["version", "string"], ["chainId", "uint256"], ["verifyingContract", "address"],
      ].filter(([k]) => domain[k] !== undefined).map(([name, type]) => ({ name, type }));
      const typed = {
        types: { EIP712Domain: domainFields, ...types },
        primaryType,
        domain: { ...domain, chainId: domain.chainId !== undefined ? Number(domain.chainId) : undefined },
        message: JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v))),
      };
      const dir = mkdtempSync(join(tmpdir(), "cb-sign-"));
      const file = join(dir, "typed.json");
      try {
        writeFileSync(file, JSON.stringify(typed), { mode: 0o600 });
        return execFileSync("cast", ["wallet", "sign", "--data", "--from-file", file, ...baseArgs], { encoding: "utf8" }).trim();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
