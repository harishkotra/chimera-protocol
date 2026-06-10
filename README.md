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
| RPC | `https://dream-rpc.somnia.network/` |
| WebSocket | `wss://dream-rpc.somnia.network/ws` |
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

## Deployed Contracts (Somnia Shannon Testnet)

### Chimera Protocol Contracts

| Contract | Address | Explorer |
|---|---|---|
| **ChimeraRegistry** (target registration + bounty escrow) | `0xa88d549425FA457d02d5A57E618D20d30BbdDcc5` | [View](https://shannon-explorer.somnia.network/address/0xa88d549425FA457d02d5A57E618D20d30BbdDcc5) |
| **MockDeFiPool** (vulnerable AMM with unsafeSwap) | `0x9faFB5Fcf4106636309baB5Ed951Cc657a85930f` | [View](https://shannon-explorer.somnia.network/address/0x9faFB5Fcf4106636309baB5Ed951Cc657a85930f) |
| **TokenA (CTA)** — Chimera Token A | `0x827A089A9E48136978AA58ccb50fF625EdEF87f8` | [View](https://shannon-explorer.somnia.network/address/0x827A089A9E48136978AA58ccb50fF625EdEF87f8) |
| **TokenB (CTB)** — Chimera Token B | `0xE3e45d25cC6502Bb38F0a306c739E34AeE54592A` | [View](https://shannon-explorer.somnia.network/address/0xE3e45d25cC6502Bb38F0a306c739E34AeE54592A) |

### Somnia Agent Core Contracts (Shannon testnet)

| Contract | Address | Explorer |
|---|---|---|
| **AgentRegistry** | `0xC9f3452090EEB519467DEa4a390976D38C008347` | [View](https://shannon-explorer.somnia.network/address/0xC9f3452090EEB519467DEa4a390976D38C008347) |
| **AgentManager** | `0x77F6dC5924652e32DBa0B4329De0a44a2C95691E` | [View](https://shannon-explorer.somnia.network/address/0x77F6dC5924652e32DBa0B4329De0a44a2C95691E) |
| **AgentExecutor** | `0x157C56dEdbAB6caD541109daabA4663Fc016026e` | [View](https://shannon-explorer.somnia.network/address/0x157C56dEdbAB6caD541109daabA4663Fc016026e) |
| **AgentVault** (funded) | `0x7cEe3142A9c6d15529C322035041af697B2B5129` | [View](https://shannon-explorer.somnia.network/address/0x7cEe3142A9c6d15529C322035041af697B2B5129) |
| **MultiCall3** | `0x841b8199E6d3Db3C6f264f6C2bd8848b3cA64223` | [View](https://shannon-explorer.somnia.network/address/0x841b8199E6d3Db3C6f264f6C2bd8848b3cA64223) |

### Key Transactions

| Description | Tx Hash | Explorer |
|---|---|---|
| Exploit: 1 CTA → ~500k CTB via unsafeSwap | `0x04f6c3c6672d15e2b8d090ed551b72fb381182b25bcee425a387920ee342aa1f` | [View](https://shannon-explorer.somnia.network/tx/0x04f6c3c6672d15e2b8d090ed551b72fb381182b25bcee425a387920ee342aa1f) |
| Register MockDeFiPool as target | `0x097a926bdfbd7fdaa736910fe94a2a3d80a162d0950d4e025037e20fda510a61` | [View](https://shannon-explorer.somnia.network/tx/0x097a926bdfbd7fdaa736910fe94a2a3d80a162d0950d4e025037e20fda510a61) |

## Running the Agent

```bash
cd agent
cp .env.example .env
# Edit .env: set SOMNIA_PRIVATE_KEY, CHIMERA_MOCK_POOL_ADDRESS, CHIMERA_REGISTRY_ADDRESS
npm install
npm start
```

The agent listens for new blocks, reads pool reserves, builds deterministic LLM inference prompts, and packages exploit calls.

If no LLM API key is configured, the agent falls back to a deterministic rule-based decision engine that evaluates `unsafeSwapPreviewAmountOut` > `10 × candidateAmountIn`. This allows the full autonomous loop (monitor → detect → decide → execute) to run without external API dependencies.

**Execution path:** The agent first attempts `AgentExecutor.executeMulticall` via the Somnia Agent Kit. If authorization is unavailable, it falls back to direct wallet transactions (`approve` + `unsafeSwap`) with explicit 5M gas limits to handle Somnia's code deposit gas costs.

## Running the Control Room

```bash
cd tui
CHIMERA_AGENT_CMD="cd ../agent && npm start" go run .
```

Or pipe agent output directly:
```bash
cd agent
npm start | ../tui/chimera-tui
```

## Architecture

```
Blocks ─► SomniaBlockListener ─► ChimeraEngine ─► Somnia Agent Core
              (reads reserves,      (LLM inference,   (AgentExecutor
               latency tracking)      parse decision,   multicall)
                                      package calls)
                                           │
                                      stdout (JSON events)
                                           │
                                    ┌──────┴──────┐
                                    │              │
                                  TUI (Go)     Web (static)
```

The project uses four Somnia Agent Core contracts:
- **AgentRegistry** — agent identity and lifecycle
- **AgentManager** — execution permissions
- **AgentExecutor** — multicall execution with gas metering
- **AgentVault** — agent-controlled fund custody
