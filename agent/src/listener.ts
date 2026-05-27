import type { JsonRpcProvider } from "ethers";

export interface BlockSnapshot {
  blockNumber: number;
  blockHash: string | null;
  blockTimestamp: number | null;
  observedAt: number;
  latencyMs: number | null;
}

export type BlockHandler = (snapshot: BlockSnapshot) => Promise<void>;

export interface ListenerOptions {
  onError?: (error: unknown) => void;
}

/// Serializes block processing so sub-second chains do not create overlapping
/// inference calls. If blocks arrive while an evaluation is running, the latest
/// block is queued and earlier intermediate blocks are intentionally skipped.
export class SomniaBlockListener {
  private readonly onBlockBound: (blockNumber: number) => void;
  private handler: BlockHandler | undefined;
  private inFlight = false;
  private queuedBlock: number | undefined;
  private started = false;

  constructor(
    private readonly provider: JsonRpcProvider,
    private readonly options: ListenerOptions = {}
  ) {
    this.onBlockBound = (blockNumber: number) => {
      void this.onBlock(blockNumber);
    };
  }

  async start(handler: BlockHandler): Promise<void> {
    if (this.started) return;
    this.handler = handler;
    this.provider.on("block", this.onBlockBound);
    this.started = true;

    const currentBlock = await this.provider.getBlockNumber();
    await this.onBlock(currentBlock);
  }

  stop(): void {
    if (!this.started) return;
    this.provider.off("block", this.onBlockBound);
    this.started = false;
  }

  private async onBlock(blockNumber: number): Promise<void> {
    if (!this.handler) return;

    if (this.inFlight) {
      this.queuedBlock = blockNumber;
      return;
    }

    this.inFlight = true;
    try {
      await this.process(blockNumber);
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.inFlight = false;

      if (this.queuedBlock !== undefined && this.queuedBlock !== blockNumber) {
        const queued = this.queuedBlock;
        this.queuedBlock = undefined;
        await this.onBlock(queued);
      } else {
        this.queuedBlock = undefined;
      }
    }
  }

  private async process(blockNumber: number): Promise<void> {
    if (!this.handler) return;

    const observedAt = Date.now();
    const block = await this.provider.getBlock(blockNumber);
    const latencyMs = block ? Math.max(0, observedAt - Number(block.timestamp) * 1000) : null;

    await this.handler({
      blockNumber,
      blockHash: block?.hash ?? null,
      blockTimestamp: block ? Number(block.timestamp) : null,
      observedAt,
      latencyMs
    });
  }
}
