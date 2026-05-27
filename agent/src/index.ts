import {
  createProvider,
  createSigner,
  createSomniaAgentKit,
  loadConfig,
  type ChimeraConfig
} from "./config.js";
import { ChimeraEngine, type ChaosEvent } from "./engine.js";
import { SomniaBlockListener } from "./listener.js";

function jsonReplacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

function emit(event: ChaosEvent): void {
  process.stdout.write(`${JSON.stringify(event, jsonReplacer)}\n`);
}

function emitError(error: unknown, block?: number): void {
  emit({
    time: new Date().toISOString(),
    type: "error",
    block,
    message: error instanceof Error ? error.message : String(error)
  });
}

async function main(): Promise<void> {
  const config: ChimeraConfig = loadConfig();
  const provider = createProvider(config);
  const signer = createSigner(config, provider);
  const kit = await createSomniaAgentKit(config, signer);

  const engine = new ChimeraEngine({
    provider,
    signer,
    kit,
    poolAddress: config.mockPoolAddress,
    registryAddress: config.registryAddress,
    minBlocksBetweenAttacks: config.minBlocksBetweenAttacks,
    log: emit
  });

  await engine.initialize();

  const listener = new SomniaBlockListener(provider, {
    onError: emitError
  });

  await listener.start(async (snapshot) => {
    try {
      await engine.evaluateBlock(snapshot);
    } catch (error) {
      emitError(error, snapshot.blockNumber);
    }
  });

  const shutdown = (signal: NodeJS.Signals): void => {
    listener.stop();
    provider.destroy();
    emit({
      time: new Date().toISOString(),
      type: "shutdown",
      message: `received ${signal}; Chimera agent stopped`
    });
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error: unknown) => {
  emitError(error);
  process.exit(1);
});
