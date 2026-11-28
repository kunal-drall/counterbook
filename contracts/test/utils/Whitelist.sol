// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice Independent re-statement of the CoreAgent whitelist (PROTOCOL_DESIGN 10), used by the
/// fuzz and invariant tests to check every raw action the agent ever sent.
library Whitelist {
    address internal constant HYPE_SYSTEM = 0x2222222222222222222222222222222222222222;

    struct Rules {
        uint32 spotAsset;
        uint64 tokenBase;
        uint64 tokenQuote;
        address quoteSystem;
    }

    function allowed(Rules memory r, bytes memory raw) internal pure returns (bool) {
        if (raw.length < 4 || raw[0] != 0x01) return false;
        uint24 id = uint24(uint8(raw[1])) << 16 | uint24(uint8(raw[2])) << 8 | uint24(uint8(raw[3]));
        bytes memory payload = new bytes(raw.length - 4);
        for (uint256 i = 0; i < payload.length; i++) {
            payload[i] = raw[i + 4];
        }
        if (id == 1) {
            if (payload.length != 7 * 32) return false;
            (uint32 asset,,,, bool reduceOnly, uint8 tif,) =
                abi.decode(payload, (uint32, bool, uint64, uint64, bool, uint8, uint128));
            return asset == r.spotAsset && !reduceOnly && (tif == 1 || tif == 3);
        }
        if (id == 11) {
            if (payload.length != 2 * 32) return false;
            (uint32 asset,) = abi.decode(payload, (uint32, uint128));
            return asset == r.spotAsset;
        }
        if (id == 13) {
            if (payload.length != 6 * 32) return false;
            (address dest, address sub, uint32 srcDex, uint32 dstDex, uint64 token,) =
                abi.decode(payload, (address, address, uint32, uint32, uint64, uint64));
            bool route = (dest == HYPE_SYSTEM && token == r.tokenBase)
                || (dest == r.quoteSystem && token == r.tokenQuote);
            return route && sub == address(0) && srcDex == type(uint32).max && dstDex == type(uint32).max;
        }
        return false;
    }
}
