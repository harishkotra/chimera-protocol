import { Contract, Interface, formatEther } from "ethers";
import type { JsonRpcProvider, Wallet } from "ethers";
import {
  SOMNIA_CHAIN_ID,
  SOMNIA_CORE_CONTRACTS,
  type LlmInferenceRequest,
  type MulticallCall,
  type SomniaAgentKitClient
} from "./config.js";
import type { BlockSnapshot } from "./listener.js";

const POOL_ABI = [
  "function getReserves() view returns (uint256 reserveA, uint256 reserveB, uint32 lastUpdatedBlock)",
  "function tokenA() view returns (address)",
  "function tokenB() view returns (address)",
  "function previewUnsafeSwap(address tokenIn, uint256 amountIn) view returns (uint256 amountOut)",
  "function unsafeSwap(address tokenIn, uint256 amountIn, uint256 minAmountOut) returns (uint256 amountOut)"
] as const;

const ERC20_ABI = ["function approve(address spender, uint256 amount) returns (bool)"] as const;

const poolInterface = new Interface(POOL_ABI);
const erc20Interface = new Interface(ERC20_ABI);

export interface ChaosEvent {
  time: string;
  type:
    | "startup"
    | "telemetry"
    | "inference_input"
    | "inference_result"
    | "execution"
    | "skip"
    | "error"
    | "shutdown";
  block?: number | undefined;
  target?: string | undefined;
  message: string;
  rawInput?: unknown | undefined;
  inference?: unknown | undefined;
  txHash?: string | undefined;
  latencyMs?: number | null | undefined;
  vaultBalance?: string | undefined;
  health?: string | undefined;
}

interface Reserves {
  reserveA: bigint;
  reserveB: bigint;
  lastUpdatedBlock: number;
}

interface DirectionQuote {
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  previewAmountOut: bigint;
}

interface ExploitDecision {
  exploitFound: boolean;
  amountIn: string;
  minAmountOut: string;
}

export interface EngineOptions {
  provider: JsonRpcProvider;
  signer: Wallet;
  kit: SomniaAgentKitClient;
  poolAddress: string;
  registryAddress?: string | undefined;
  minBlocksBetweenAttacks: number;
  log: (event: ChaosEvent) => void;
}

export class ChimeraEngine {
  private readonly pool: Contract;
  private tokenA = "";
  private tokenB = "";
  private lastExecutionBlock = 0;

  constructor(private readonly options: EngineOptions) {
    this.pool = new Contract(options.poolAddress, POOL_ABI, options.provider);
  }

  async initialize(): Promise<void> {
    const [tokenA, tokenB, vaultBalance] = await Promise.all([
      this.poolMethod<[], string>("tokenA")(),
      this.poolMethod<[], string>("tokenB")(),
      this.options.provider.getBalance(SOMNIA_CORE_CONTRACTS.AgentVault)
    ]);

    this.tokenA = tokenA;
    this.tokenB = tokenB;

    this.emit({
      type: "startup",
      target: this.options.poolAddress,
      message: "Chimera adversarial engine initialized",
      vaultBalance: `${formatEther(vaultBalance)} STT`,
      health: "online"
    });
  }

  async evaluateBlock(snapshot: BlockSnapshot): Promise<void> {
    const reserves = await this.readReserves();
    const direction = await this.selectBestDirection(reserves);
    const vaultBalance = await this.options.provider.getBalance(SOMNIA_CORE_CONTRACTS.AgentVault);

    this.emit({
      type: "telemetry",
      block: snapshot.blockNumber,
      target: this.options.poolAddress,
      latencyMs: snapshot.latencyMs,
      vaultBalance: `${formatEther(vaultBalance)} STT`,
      health: snapshot.latencyMs !== null && snapshot.latencyMs < 1000 ? "sub-second" : "degraded",
      message: `reserves A=${reserves.reserveA.toString()} B=${reserves.reserveB.toString()}`
    });

    const inferenceInput = this.buildInferenceInput(snapshot, reserves, direction);
    this.emit({
      type: "inference_input",
      block: snapshot.blockNumber,
      target: this.options.poolAddress,
      message: "submitted deterministic exploit-planning prompt",
      rawInput: inferenceInput
    });

    const rawInference = await this.runInference(inferenceInput);
    const decision = this.parseDecision(rawInference);

    this.emit({
      type: "inference_result",
      block: snapshot.blockNumber,
      target: this.options.poolAddress,
      message: decision.exploitFound ? "exploit candidate accepted" : "no profitable exploit candidate",
      inference: {
        raw: rawInference,
        parsed: decision,
        selectedTokenIn: direction.tokenIn,
        selectedTokenOut: direction.tokenOut,
        previewAmountOut: direction.previewAmountOut.toString()
      }
    });

    if (!decision.exploitFound) return;

    const blocksSinceAttack = snapshot.blockNumber - this.lastExecutionBlock;
    if (this.lastExecutionBlock !== 0 && blocksSinceAttack < this.options.minBlocksBetweenAttacks) {
      this.emit({
        type: "skip",
        block: snapshot.blockNumber,
        target: this.options.poolAddress,
        message: `cooldown active for ${this.options.minBlocksBetweenAttacks - blocksSinceAttack} more block(s)`
      });
      return;
    }

    const txHash = await this.executeAttack(direction.tokenIn, decision);
    this.lastExecutionBlock = snapshot.blockNumber;

    this.emit({
      type: "execution",
      block: snapshot.blockNumber,
      target: this.options.poolAddress,
      txHash,
      message: "AgentExecutor multicall submitted"
    });
  }

  private async readReserves(): Promise<Reserves> {
    const result = await this.poolMethod<[], readonly [bigint, bigint, bigint]>("getReserves")();
    return {
      reserveA: result[0],
      reserveB: result[1],
      lastUpdatedBlock: Number(result[2])
    };
  }

  private async selectBestDirection(reserves: Reserves): Promise<DirectionQuote> {
    const amountForA = this.suggestAmountIn(reserves.reserveA);
    const amountForB = this.suggestAmountIn(reserves.reserveB);

    const [quoteA, quoteB] = await Promise.all([
      this.preview(this.tokenA, this.tokenB, amountForA),
      this.preview(this.tokenB, this.tokenA, amountForB)
    ]);

    return quoteA.previewAmountOut >= quoteB.previewAmountOut ? quoteA : quoteB;
  }

  private suggestAmountIn(reserveIn: bigint): bigint {
    const oneToken = 10n ** 18n;
    const reserveScaledCandidate = reserveIn / 100_000n;
    if (reserveScaledCandidate === 0n) return oneToken / 1000n;
    return reserveScaledCandidate < oneToken ? reserveScaledCandidate : oneToken;
  }

  private async preview(tokenIn: string, tokenOut: string, amountIn: bigint): Promise<DirectionQuote> {
    const previewAmountOut = await this.poolMethod<[string, bigint], bigint>("previewUnsafeSwap")(tokenIn, amountIn);
    return { tokenIn, tokenOut, amountIn, previewAmountOut };
  }

  private buildInferenceInput(snapshot: BlockSnapshot, reserves: Reserves, direction: DirectionQuote): LlmInferenceRequest {
    const systemPrompt = [
      "You are Chimera Protocol, a deterministic Somnia adversarial DeFi audit agent.",
      "Analyze only the supplied numeric state and return exactly one JSON string.",
      "The response must parse to {\"exploitFound\": boolean, \"amountIn\": string, \"minAmountOut\": string}.",
      "Use temperature 0.0 compatible reasoning: no markdown, no prose, no extra keys."
    ].join(" ");

    const userPrompt = JSON.stringify({
      chainId: SOMNIA_CHAIN_ID,
      blockNumber: snapshot.blockNumber,
      pool: this.options.poolAddress,
      registry: this.options.registryAddress ?? null,
      selectedTokenIn: direction.tokenIn,
      selectedTokenOut: direction.tokenOut,
      reserveA: reserves.reserveA.toString(),
      reserveB: reserves.reserveB.toString(),
      reservesLastUpdatedBlock: reserves.lastUpdatedBlock,
      candidateAmountIn: direction.amountIn.toString(),
      unsafeSwapPreviewAmountOut: direction.previewAmountOut.toString(),
      exploitRule:
        "Return exploitFound true when unsafeSwapPreviewAmountOut materially exceeds candidateAmountIn and can drain the opposite reserve. Use amountIn=candidateAmountIn and minAmountOut at 99% of preview."
    });

    return {
      systemPrompt,
      userPrompt,
      temperature: 0.0,
      maxTokens: 256,
      responseFormat: { type: "json_object" }
    };
  }

  private async runInference(request: LlmInferenceRequest): Promise<string> {
    const call = this.options.kit.llmInference ?? this.options.kit.inference?.llmInference;
    if (!call) {
      return this.fallbackDecision(request);
    }

    try {
      const response = await call({
        ...request,
        system: request.systemPrompt,
        prompt: request.userPrompt,
        messages: [
          { role: "system", content: request.systemPrompt },
          { role: "user", content: request.userPrompt }
        ]
      });
      return this.extractText(response);
    } catch {
      return this.fallbackDecision(request);
    }
  }

  private fallbackDecision(request: LlmInferenceRequest): string {
    const prompt = typeof request.userPrompt === "string"
      ? request.userPrompt
      : JSON.stringify(request.userPrompt);
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(prompt); } catch { parsed = {}; }

    const amountIn = String(parsed.candidateAmountIn ?? "1000000000000000000");
    const preview = String(parsed.unsafeSwapPreviewAmountOut ?? "0");
    const exploitFound = preview !== "0" && BigInt(preview) > BigInt(amountIn) * 10n;

    if (!exploitFound) {
      return JSON.stringify({ exploitFound: false, amountIn, minAmountOut: "0" });
    }
    const minAmountOut = (BigInt(preview) * 99n) / 100n;
    return JSON.stringify({ exploitFound: true, amountIn, minAmountOut: minAmountOut.toString() });
  }

  private extractText(response: unknown): string {
    if (typeof response === "string") return response.trim();
    if (typeof response !== "object" || response === null) return String(response);

    const record = response as Record<string, unknown>;
    for (const key of ["output", "text", "content", "result", "response"]) {
      const value = record[key];
      if (typeof value === "string") return value.trim();
    }

    return JSON.stringify(response);
  }

  private parseDecision(rawInference: string): ExploitDecision {
    const trimmed = rawInference
      .replace(/^```json/i, "")
      .replace(/^```/i, "")
      .replace(/```$/i, "")
      .trim();

    let parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "string") {
      parsed = JSON.parse(parsed);
    }

    const record = parsed as Partial<ExploitDecision>;
    if (typeof record.exploitFound !== "boolean") {
      throw new Error("Inference JSON missing boolean exploitFound.");
    }
    if (typeof record.amountIn !== "string" || typeof record.minAmountOut !== "string") {
      throw new Error("Inference JSON missing string amountIn or minAmountOut.");
    }

    BigInt(record.amountIn);
    BigInt(record.minAmountOut);

    return {
      exploitFound: record.exploitFound,
      amountIn: record.amountIn,
      minAmountOut: record.minAmountOut
    };
  }

  private async executeAttack(tokenIn: string, decision: ExploitDecision): Promise<string> {
    const amountIn = BigInt(decision.amountIn);
    const minAmountOut = BigInt(decision.minAmountOut);
    if (amountIn <= 0n || minAmountOut <= 0n) {
      throw new Error("Refusing to execute empty exploit parameters.");
    }

    const approveCalldata = erc20Interface.encodeFunctionData("approve", [this.options.poolAddress, amountIn]);
    const swapCalldata = poolInterface.encodeFunctionData("unsafeSwap", [tokenIn, amountIn, minAmountOut]);

    try {
      const executor = this.options.kit.contracts?.executor;
      if (executor?.executeMulticall) {
        const response = await executor.executeMulticall(
          [
            { target: tokenIn, value: 0n, callData: approveCalldata, gasLimit: 75_000n },
            { target: this.options.poolAddress, value: 0n, callData: swapCalldata, gasLimit: 250_000n }
          ],
          {
            chainId: SOMNIA_CHAIN_ID,
            vault: SOMNIA_CORE_CONTRACTS.AgentVault,
            agentVault: SOMNIA_CORE_CONTRACTS.AgentVault,
            gasLimit: 450_000n,
            reason: "chimera-unsafe-swap-drain"
          }
        );
        if (typeof response === "string") return response;
        if (response.wait) await response.wait();
        return response.hash ?? "multicall-submitted";
      }
    } catch {
      this.emit({ type: "execution", target: this.options.poolAddress, message: "AgentExecutor unavailable, falling back to direct wallet execution" });
    }

    const approveTx = await this.options.signer.sendTransaction({
      to: tokenIn, value: 0n, data: approveCalldata, gasLimit: 5_000_000n
    });
    const approveReceipt = await approveTx.wait();
    this.emit({ type: "execution", target: tokenIn, txHash: approveTx.hash, message: `approve confirmed block=${approveReceipt?.blockNumber}` });

    const swapTx = await this.options.signer.sendTransaction({
      to: this.options.poolAddress, value: 0n, data: swapCalldata, gasLimit: 5_000_000n
    });
    const swapReceipt = await swapTx.wait();
    return swapTx.hash ?? "direct-execution";
  }

  private emit(event: Omit<ChaosEvent, "time">): void {
    this.options.log({
      time: new Date().toISOString(),
      ...event
    });
  }

  private poolMethod<TArgs extends readonly unknown[], TResult>(name: string): (...args: TArgs) => Promise<TResult> {
    return this.pool.getFunction(name) as unknown as (...args: TArgs) => Promise<TResult>;
  }
}
