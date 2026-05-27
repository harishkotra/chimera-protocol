# Chimera Protocol

Chimera Protocol is a Somnia Shannon testnet project for adversarial DeFi testing. The goal is to give builders a practical "Chaos Monkey for DeFi": register a protocol, monitor state changes in real time, use deterministic agent reasoning to identify exploit-shaped behavior, and execute bounded testnet simulations before a protocol moves toward production.

## What Is Built

- Solidity registry for target protocol registration, bounty escrow, agent callbacks, and bounded payout accounting.
- Mock constant-product DeFi pool with a deliberate `unsafeSwap` decimal-normalization bug for demos.
- TypeScript adversarial agent runtime using `ethers` and `somnia-agent-kit`.
- Deterministic inference prompt flow constrained to strict JSON output.
- Agent execution path that packages `approve + unsafeSwap` calls for AgentExecutor-style multicall execution.
- Go Bubble Tea terminal control room for live block telemetry, vault status, target addresses, inference logs, transaction hashes, and audit trail events.

## Current Network

The project is configured for Somnia Testnet / Shannon.

| Field | Value |
| --- | --- |
| Chain ID | `50312` |
| RPC | `https://api.infra.testnet.somnia.network/` |
| WebSocket | `wss://api.infra.testnet.somnia.network/ws` |
| Symbol | `STT` |
| Explorer | `https://shannon-explorer.somnia.network/` |
| Faucet | `https://testnet.somnia.network/` |
| MultiCallV3 | `0x841b8199E6d3Db3C6f264f6C2bd8848b3cA64223` |

## Project Structure

```text
contracts/  Solidity registry, vulnerable pool, and Foundry deploy script
agent/      TypeScript adversarial agent runtime
tui/        Go terminal control room
```

## Local Verification

```bash
cd contracts
forge build

cd ../agent
npm install
npm run typecheck
npm run build

cd ../tui
go test ./...
```

## Testnet Flow

1. Create a fresh testnet-only wallet.
2. Fund it with STT from the Somnia Shannon faucet.
3. Deploy the registry and mock pool:

```bash
cd contracts
export PRIVATE_KEY=0xYOUR_TESTNET_PRIVATE_KEY

forge script script/Deploy.s.sol:Deploy \
  --rpc-url somnia_testnet \
  --broadcast
```

4. Export the deployed addresses for the agent:

```bash
cd ../agent
export SOMNIA_PRIVATE_KEY=0xYOUR_TESTNET_PRIVATE_KEY
export SOMNIA_RPC_URL=https://api.infra.testnet.somnia.network/
export CHIMERA_REGISTRY_ADDRESS=0xDEPLOYED_REGISTRY
export CHIMERA_MOCK_POOL_ADDRESS=0xDEPLOYED_POOL

npm start
```

5. Run the control room:

```bash
cd ../tui
CHIMERA_AGENT_CMD="cd ../agent && npm start" go run .
```

## Checkpoint 2 Context

This checkpoint focuses on the working technical foundation: contracts, agent loop, deterministic exploit-planning interface, execution packaging, and an operational monitoring UI. The remaining work is integration polish around the live Somnia Agent Core execution path, demo recording, and a presentation deck.
