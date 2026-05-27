// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ChimeraRegistry} from "../src/ChimeraRegistry.sol";
import {MockDeFiPool, MockERC20} from "../src/MockDeFiPool.sol";

interface Vm {
    function addr(uint256 privateKey) external returns (address);
    function envUint(string calldata key) external returns (uint256);
    function startBroadcast(uint256 privateKey) external;
    function stopBroadcast() external;
}

/// @notice Dependency-free Foundry deploy script for Somnia Testnet.
contract Deploy {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // Hackathon-provided Somnia Agent Core contracts for Shannon testnet.
    // Current Somnia docs publish network details but not these Agent Core addresses.
    address private constant SOMNIA_AGENT_MANAGER = 0x77F6dC5924652e32DBa0B4329De0a44a2C95691E;
    address private constant SOMNIA_AGENT_EXECUTOR = 0x157C56dEdbAB6caD541109daabA4663Fc016026e;

    function run() external returns (ChimeraRegistry registry, MockERC20 tokenA, MockERC20 tokenB, MockDeFiPool pool) {
        uint256 privateKey = VM.envUint("PRIVATE_KEY");
        address deployer = VM.addr(privateKey);

        VM.startBroadcast(privateKey);

        registry = new ChimeraRegistry(SOMNIA_AGENT_MANAGER, SOMNIA_AGENT_EXECUTOR);
        tokenA = new MockERC20("Chimera Token A", "CTA");
        tokenB = new MockERC20("Chimera Token B", "CTB");
        pool = new MockDeFiPool(address(tokenA), address(tokenB));

        tokenA.mint(deployer, 1_000_000 ether);
        tokenB.mint(deployer, 1_000_000 ether);

        tokenA.approve(address(pool), 500_000 ether);
        tokenB.approve(address(pool), 500_000 ether);
        pool.seedLiquidity(500_000 ether, 500_000 ether);

        registry.registerTarget{value: 1 ether}(
            address(pool), "ipfs://chimera/mock-defi-pool-demo", 0.25 ether, address(0)
        );

        VM.stopBroadcast();
    }
}
