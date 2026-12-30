import type {StructuredAppendRead} from '@kubohiroya/qrcode-structured-append';
import {PairingAssembler} from '../../src/qr/courier.js';
import type {PairingMessage, QrMessageKind} from '../../src/qr/message.js';

export interface CodeRead {
  readonly bytes: Uint8Array;
  readonly sequenceIndex: number;
  readonly sequenceSize: number;
  readonly sequenceId: string;
}

/**
 * Collects the codes of the one message this device is waiting for. Codes of
 * anything else in view — another pair's screen, an older attempt — are
 * dropped, and collecting starts again.
 */
export class MessageCollector {
  private readonly assembler = new PairingAssembler();

  public constructor(
    private readonly kind: QrMessageKind,
    private readonly replyTo = '',
    /** Where every device has its own ID, only codes from and to these belong here. */
    private readonly peers?: {readonly from: string; readonly to: string}
  ) {}

  public get progress(): {received: number; required: number; missing: readonly number[]} {
    return {
      received: this.assembler.receivedCount(),
      required: this.assembler.requiredCount(),
      missing: this.assembler.missingParts()
    };
  }

  /** Whether the codes so far already tell that this is the message waited for. */
  public get verified(): boolean {
    return this.assembler.header() !== undefined;
  }

  /** Returns the message once every code of it has been read. */
  public async add(read: CodeRead): Promise<PairingMessage | undefined> {
    // A message that fits one code has no Structured Append header.
    const single = read.sequenceSize < 2;
    const part = {
      bytes: read.bytes,
      index: single ? 0 : read.sequenceIndex,
      count: single ? 1 : read.sequenceSize,
      parity: single ? xor(read.bytes) : Number(read.sequenceId)
    };
    try {
      if (!this.belongs(part)) {
        // The sequence being collected may be the stale one, so follow the new one.
        this.assembler.clear();
        this.assembler.add(part);
      }
      const header = this.assembler.header();
      const other =
        header && this.peers && (header.senderPeerId !== this.peers.from || header.targetPeerId !== this.peers.to);
      if (header && (other || header.kind !== this.kind || header.replyTo !== this.replyTo)) {
        this.assembler.clear();
        return undefined;
      }
      if (!this.assembler.isComplete()) return undefined;
      return await this.assembler.assemble();
    } catch {
      this.assembler.clear();
      return undefined;
    }
  }

  /** Two sequences sometimes share a parity; then the same position holds different bytes. */
  private belongs(part: StructuredAppendRead): boolean {
    try {
      return this.assembler.add(part).result !== 'foreign';
    } catch {
      return false;
    }
  }
}

function xor(bytes: Uint8Array): number {
  let value = 0;
  for (const byte of bytes) value ^= byte;
  return value;
}
