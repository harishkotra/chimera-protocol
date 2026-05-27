import { createRequire } from "node:module";
import { AbiCoder, JsonRpcProvider, Wallet } from "ethers";

const require = createRequire(import.meta.url);

export const SOMNIA_CHAIN_ID = 50312;
export const SOMNIA_RPC_URL = process.env.SOMNIA_RPC_URL ?? "https://api.infra.testnet.somnia.network/";
export const SOMNIA_WS_URL = process.env.SOMNIA_WS_URL ?? "wss://api.infra.testnet.somnia.network/ws";
export const SOMNIA_EXPLORER_URL = "https://shannon-explorer.somnia.network/";
export const SOMNIA_FAUCET_URL = "https://testnet.somnia.network/";
export const SOMNIA_MULTICALL_V3 = "0x841b8199E6d3Db3C6f264f6C2bd8848b3cA64223";

export const SOMNIA_CORE_CONTRACTS = {
  AgentRegistry: process.env.SOMNIA_AGENT_REGISTRY ?? "0xC9f3452090EEB519467DEa4a390976D38C008347",
  AgentManager: process.env.SOMNIA_AGENT_MANAGER ?? "0x77F6dC5924652e32DBa0B4329De0a44a2C95691E",
  AgentExecutor: process.env.SOMNIA_AGENT_EXECUTOR ?? "0x157C56dEdbAB6caD541109daabA4663Fc016026e",
  AgentVault: process.env.SOMNIA_AGENT_VAULT ?? "0x7cEe3142A9c6d15529C322035041af697B2B5129",
  MultiCallV3: process.env.SOMNIA_MULTICALL_V3 ?? SOMNIA_MULTICALL_V3
} as const;

export interface LlmInferenceRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature: 0.0;
  maxTokens?: number;
  responseFormat?: { type: "json_object" };
}

export interface MulticallCall {
  target: string;
  value: bigint;
  callData: string;
  gasLimit?: bigint;
}

export interface TransactionLike {
  hash?: string;
  wait?: () => Promise<unknown>;
}

export interface SomniaAgentKitClient {
  llmInference?: (request: LlmInferenceRequest & Record<string, unknown>) => Promise<unknown>;
  inference?: {
    llmInference?: (request: LlmInferenceRequest & Record<string, unknown>) => Promise<unknown>;
  };
  contracts?: {
    executor?: {
      executeMulticall?: (
        calls: MulticallCall[],
        options?: Record<string, unknown>
      ) => Promise<TransactionLike | string>;
    };
  };
}

interface SomniaAgentKitModule {
  SomniaAgentKit?: new (config: Record<string, unknown>) => SomniaAgentKitClient;
  default?: new (config: Record<string, unknown>) => SomniaAgentKitClient;
}

interface RawLLMAdapter {
  generate?: (prompt: string, options?: Record<string, unknown>) => Promise<unknown>;
  chat?: (messages: Array<Record<string, string>>, options?: Record<string, unknown>) => Promise<unknown>;
  query?: (prompt: string, options?: Record<string, unknown>) => Promise<unknown>;
}

interface RawExecutor {
  executeMulticall?: (calls: MulticallCall[], options?: Record<string, unknown>) => Promise<TransactionLike | string>;
  executeTask?: (...args: unknown[]) => Promise<TransactionLike | string>;
  executionFee?: () => Promise<bigint>;
}

interface RawSomniaAgentKit extends SomniaAgentKitClient {
  initialize?: () => Promise<void>;
  getLLM?: () => RawLLMAdapter;
  contracts?: {
    executor?: RawExecutor;
    AgentExecutor?: RawExecutor;
  };
}

export interface ChimeraConfig {
  chainId: number;
  rpcUrl: string;
  privateKey: string;
  mockPoolAddress: string;
  registryAddress?: string | undefined;
  minBlocksBetweenAttacks: number;
  wsUrl: string;
}

export function loadConfig(): ChimeraConfig {
  const privateKey = process.env.SOMNIA_PRIVATE_KEY ?? process.env.PRIVATE_KEY;
  if (!privateKey) {
    throw new Error("Set SOMNIA_PRIVATE_KEY or PRIVATE_KEY before starting the Chimera agent.");
  }

  const mockPoolAddress = process.env.CHIMERA_MOCK_POOL_ADDRESS;
  if (!mockPoolAddress) {
    throw new Error("Set CHIMERA_MOCK_POOL_ADDRESS to the deployed MockDeFiPool address.");
  }

  const minBlocksBetweenAttacks = Number.parseInt(process.env.CHIMERA_MIN_BLOCKS_BETWEEN_ATTACKS ?? "3", 10);

  return {
    chainId: SOMNIA_CHAIN_ID,
    rpcUrl: SOMNIA_RPC_URL,
    privateKey,
    mockPoolAddress,
    registryAddress: process.env.CHIMERA_REGISTRY_ADDRESS,
    minBlocksBetweenAttacks: Number.isFinite(minBlocksBetweenAttacks) ? minBlocksBetweenAttacks : 3,
    wsUrl: SOMNIA_WS_URL
  };
}

export function createProvider(config: ChimeraConfig): JsonRpcProvider {
  const provider = new JsonRpcProvider(config.rpcUrl, {
    chainId: config.chainId,
    name: "somnia-shannon-testnet"
  });
  provider.pollingInterval = Number.parseInt(process.env.SOMNIA_POLLING_INTERVAL_MS ?? "250", 10);
  return provider;
}

export function createSigner(config: ChimeraConfig, provider: JsonRpcProvider): Wallet {
  return new Wallet(config.privateKey, provider);
}

export async function createSomniaAgentKit(config: ChimeraConfig, signer: Wallet): Promise<SomniaAgentKitClient> {
  process.env.DOTENV_CONFIG_QUIET ??= "true";
  process.env.SOMNIA_RPC_URL ??= config.rpcUrl;
  process.env.AGENT_REGISTRY_ADDRESS ??= SOMNIA_CORE_CONTRACTS.AgentRegistry;
  process.env.AGENT_MANAGER_ADDRESS ??= SOMNIA_CORE_CONTRACTS.AgentManager;
  process.env.AGENT_EXECUTOR_ADDRESS ??= SOMNIA_CORE_CONTRACTS.AgentExecutor;
  process.env.AGENT_VAULT_ADDRESS ??= SOMNIA_CORE_CONTRACTS.AgentVault;

  const module = require("somnia-agent-kit") as SomniaAgentKitModule;
  const Kit = module.SomniaAgentKit ?? module.default;

  if (!Kit) {
    throw new Error("somnia-agent-kit did not export SomniaAgentKit or a default constructor.");
  }

  const rawKit = new Kit({
    network: {
      name: "somnia-shannon-testnet",
      chainId: config.chainId,
      rpcUrl: config.rpcUrl,
      multicall: SOMNIA_CORE_CONTRACTS.MultiCallV3,
      token: "STT"
    },
    contracts: {
      agentRegistry: SOMNIA_CORE_CONTRACTS.AgentRegistry,
      agentManager: SOMNIA_CORE_CONTRACTS.AgentManager,
      agentExecutor: SOMNIA_CORE_CONTRACTS.AgentExecutor,
      agentVault: SOMNIA_CORE_CONTRACTS.AgentVault
    },
    privateKey: config.privateKey,
    llmProvider: buildLLMProviderConfig(),
    defaultGasLimit: 450_000n,
    logLevel: "warn",
    metricsEnabled: true,
    telemetryEnabled: true,
    options: {
      provider: signer.provider,
      signer,
      deterministicInference: true,
      temperature: 0.0
    }
  }) as RawSomniaAgentKit;

  if (rawKit.initialize) {
    await rawKit.initialize();
  }

  return normalizeSomniaKit(rawKit);
}

function buildLLMProviderConfig(): Record<string, unknown> {
  const provider = process.env.CHIMERA_LLM_PROVIDER ?? process.env.SOMNIA_LLM_PROVIDER ?? "custom";
  const apiKey = process.env.SOMNIA_LLM_API_KEY ?? process.env.OPENAI_API_KEY;
  const baseUrl = process.env.SOMNIA_LLM_BASE_URL ?? process.env.OPENAI_BASE_URL;
  const model = process.env.SOMNIA_LLM_MODEL ?? "somnia-deterministic-llm";

  const config: Record<string, unknown> = { provider, model };
  if (apiKey) config.apiKey = apiKey;
  if (baseUrl) config.baseUrl = baseUrl;
  return config;
}

function normalizeSomniaKit(rawKit: RawSomniaAgentKit): SomniaAgentKitClient {
  return {
    llmInference: async (request) => runLLMInference(rawKit, request),
    inference: {
      llmInference: async (request) => runLLMInference(rawKit, request)
    },
    contracts: {
      executor: {
        executeMulticall: async (calls, options) => executeMulticall(rawKit, calls, options)
      }
    }
  };
}

async function runLLMInference(
  rawKit: RawSomniaAgentKit,
  request: LlmInferenceRequest & Record<string, unknown>
): Promise<unknown> {
  if (rawKit.llmInference) return rawKit.llmInference(request);
  if (rawKit.inference?.llmInference) return rawKit.inference.llmInference(request);

  const llm = rawKit.getLLM?.();
  if (!llm) {
    throw new Error("SomniaAgentKit does not expose llmInference or getLLM().");
  }

  const options = {
    temperature: request.temperature,
    maxTokens: request.maxTokens
  };

  if (llm.chat) {
    const response = await llm.chat(
      [
        { role: "system", content: request.systemPrompt },
        { role: "user", content: request.userPrompt }
      ],
      options
    );
    return extractLLMContent(response);
  }

  const prompt = `${request.systemPrompt}\n\n${request.userPrompt}`;
  if (llm.generate) return extractLLMContent(await llm.generate(prompt, options));
  if (llm.query) return extractLLMContent(await llm.query(prompt, options));

  throw new Error("Configured Somnia LLM adapter has no chat, generate, or query method.");
}

async function executeMulticall(
  rawKit: RawSomniaAgentKit,
  calls: MulticallCall[],
  options: Record<string, unknown> = {}
): Promise<TransactionLike | string> {
  const executor = rawKit.contracts?.executor ?? rawKit.contracts?.AgentExecutor;
  if (!executor) {
    throw new Error("SomniaAgentKit contracts.executor is unavailable.");
  }

  if (executor.executeMulticall) {
    return executor.executeMulticall(calls, options);
  }

  if (!executor.executeTask) {
    throw new Error("Somnia AgentExecutor exposes neither executeMulticall nor executeTask.");
  }

  const encodedCalls = calls.map((call) => ({
    target: call.target,
    value: call.value,
    callData: call.callData,
    gasLimit: call.gasLimit ?? 0n
  }));

  const payload = AbiCoder.defaultAbiCoder().encode(
    ["tuple(address target,uint256 value,bytes callData,uint256 gasLimit)[]"],
    [encodedCalls]
  );

  const gasLimit = typeof options.gasLimit === "bigint" ? options.gasLimit : 450_000n;
  const vault = typeof options.agentVault === "string" ? options.agentVault : SOMNIA_CORE_CONTRACTS.AgentVault;
  const fee = executor.executionFee ? await executor.executionFee() : 0n;

  return executor.executeTask(vault, payload, gasLimit, { value: fee });
}

function extractLLMContent(response: unknown): unknown {
  if (typeof response !== "object" || response === null) return response;
  const record = response as Record<string, unknown>;
  return record.content ?? record.output ?? record.text ?? response;
}
