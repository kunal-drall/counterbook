// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Vm} from "forge-std/Vm.sol";

/// @notice Failure modes shared by every precompile mock (etched at the precompile address).
library MockMode {
    uint8 internal constant NORMAL = 0;
    uint8 internal constant REVERT = 1; // call reverts
    uint8 internal constant EMPTY = 2; // returns 0 bytes
    uint8 internal constant GAS_BURN = 3; // consumes all forwarded gas (INVALID opcode)
    uint8 internal constant ZERO = 4; // correct length, all words zero
    uint8 internal constant BAD_LENGTH = 5; // one byte too long
    uint8 internal constant OVERSIZED = 6; // a word that does not fit uint64 / bool
    uint8 internal constant COUNT = 7;
}

/// @notice Base for precompile mocks. Precompile inputs are abi.encode(args) without a selector, so
/// their first 4 bytes are zero and they land in `fallback`; setters have normal selectors.
abstract contract PrecompileMock {
    uint8 public mode;

    function setMode(uint8 m) external {
        mode = m;
    }

    function _respond(bytes memory normal) internal view {
        uint8 m = mode;
        uint256 len = normal.length;
        if (m == MockMode.REVERT) revert("precompile mock: revert");
        if (m == MockMode.EMPTY) {
            assembly {
                return(0, 0)
            }
        }
        if (m == MockMode.GAS_BURN) {
            assembly {
                invalid()
            }
        }
        bytes memory out = normal;
        if (m == MockMode.ZERO) {
            out = new bytes(len);
        } else if (m == MockMode.BAD_LENGTH) {
            out = bytes.concat(normal, hex"00");
        } else if (m == MockMode.OVERSIZED) {
            out = bytes.concat(bytes32(type(uint256).max));
            for (uint256 i = 32; i < len; i += 32) {
                out = bytes.concat(out, bytes32(type(uint256).max));
            }
        }
        assembly {
            return(add(out, 32), mload(out))
        }
    }
}

/// @notice 0x080e: bbo(uint32 asset) -> (uint64 bid, uint64 ask).
contract BboMock is PrecompileMock {
    mapping(uint32 => uint64) public bidOf;
    mapping(uint32 => uint64) public askOf;

    function setBbo(uint32 asset, uint64 bid, uint64 ask) external {
        bidOf[asset] = bid;
        askOf[asset] = ask;
    }

    fallback() external {
        uint32 asset = abi.decode(msg.data, (uint32));
        _respond(abi.encode(bidOf[asset], askOf[asset]));
    }
}

/// @notice 0x0807 oraclePx(uint32) / 0x0808 spotPx(uint32) -> uint64.
contract PxMock is PrecompileMock {
    mapping(uint32 => uint64) public pxOf;

    function setPx(uint32 index, uint64 px) external {
        pxOf[index] = px;
    }

    fallback() external {
        uint32 index = abi.decode(msg.data, (uint32));
        _respond(abi.encode(pxOf[index]));
    }
}

/// @notice 0x0801: spotBalance(address, uint64 token) -> (uint64 total, uint64 hold, uint64 entryNtl).
contract SpotBalanceMock is PrecompileMock {
    struct Bal {
        uint64 total;
        uint64 hold;
        uint64 entryNtl;
    }

    mapping(address => mapping(uint64 => Bal)) public bal;

    function setBalance(address user, uint64 token, uint64 total, uint64 hold) external {
        bal[user][token] = Bal(total, hold, 0);
    }

    fallback() external {
        (address user, uint64 token) = abi.decode(msg.data, (address, uint64));
        Bal memory b = bal[user][token];
        _respond(abi.encode(b.total, b.hold, b.entryNtl));
    }
}

/// @notice 0x0810: coreUserExists(address) -> bool.
contract UserExistsMock is PrecompileMock {
    mapping(address => bool) public exists;

    function setExists(address user, bool e) external {
        exists[user] = e;
    }

    fallback() external {
        address user = abi.decode(msg.data, (address));
        _respond(abi.encode(exists[user]));
    }
}

/// @notice CoreWriter mock (etched at 0x3333...3333). Records every raw action.
/// @dev Recording uses storage, which would cost ~200k gas per action and is not part of the real
/// CoreWriter's cost, so gas metering is paused while recording. The real CoreWriter's own gas
/// cost is therefore not reflected in gas snapshots.
contract MockCoreWriter {
    Vm internal constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    event RawAction(address indexed user, bytes data);

    struct Action {
        address sender;
        uint64 blockNumber;
        bytes data;
    }

    Action[] internal _actions;

    function sendRawAction(bytes calldata data) external {
        VM.pauseGasMetering();
        _actions.push(Action(msg.sender, uint64(block.number), data));
        VM.resumeGasMetering();
        emit RawAction(msg.sender, data);
    }

    function count() external view returns (uint256) {
        return _actions.length;
    }

    function actionAt(uint256 i)
        external
        view
        returns (address sender, uint64 blockNumber, bytes memory data)
    {
        Action storage a = _actions[i];
        return (a.sender, a.blockNumber, a.data);
    }
}

/// @notice Records native HYPE sent to the HYPE system address 0x2222...2222.
contract HypeSystemMock {
    struct Credit {
        address from;
        uint256 amount;
        uint64 blockNumber;
    }

    Credit[] internal _credits;

    receive() external payable {
        _credits.push(Credit(msg.sender, msg.value, uint64(block.number)));
    }

    function count() external view returns (uint256) {
        return _credits.length;
    }

    function creditAt(uint256 i) external view returns (address, uint256, uint64) {
        Credit storage c = _credits[i];
        return (c.from, c.amount, c.blockNumber);
    }
}

/// @notice Circle CoreDepositWallet mock: pulls the token and records the deposit.
contract MockCoreDepositWallet {
    struct Dep {
        address from;
        uint256 amount;
        uint32 dex;
        uint64 blockNumber;
    }

    IERC20 public immutable token;
    Dep[] internal _deps;

    constructor(IERC20 token_) {
        token = token_;
    }

    function deposit(uint256 amount, uint32 destinationDex) external {
        token.transferFrom(msg.sender, address(this), amount);
        _deps.push(Dep(msg.sender, amount, destinationDex, uint64(block.number)));
    }

    function count() external view returns (uint256) {
        return _deps.length;
    }

    function depositAt(uint256 i) external view returns (address, uint256, uint32, uint64) {
        Dep storage d = _deps[i];
        return (d.from, d.amount, d.dex, d.blockNumber);
    }
}

/// @notice 6-decimal test stand-in for USDC.
contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin (test)", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
