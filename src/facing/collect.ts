import type {StructuredAppendRead} from '@kubohiroya/qrcode-structured-append';
import {PairingAssembler, readPiece} from '../qr/courier.js';
import type {PairingMessage, QrMessageKind} from '../qr/message.js';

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

  private readonly kind: QrMessageKind;
  private readonly replyTo: string;

  public constructor(kind: QrMessageKind, replyTo = '') {
    this.kind = kind;
    this.replyTo = replyTo;
  }

  public get progress(): {
    received: number;
    required: number;
    missing: readonly number[];
  } {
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
  public add(read: CodeRead): PairingMessage | undefined {
    // A message that fits one code, or the rest of one, has no Structured Append header.
    const single = read.sequenceSize < 2;
    if (single && !this.assembler.takes(read.bytes)) return undefined;
    const part = {
      bytes: read.bytes,
      index: single ? 0 : read.sequenceIndex,
      count: single ? 1 : read.sequenceSize,
      parity: single ? 0 : Number(read.sequenceId)
    };
    try {
      if (!this.belongs(part)) {
        // The sequence being collected may be the stale one, so follow the new one.
        this.assembler.clear();
        this.assembler.add(part);
      }
      const header = this.assembler.header();
      if (header && (header.kind !== this.kind || header.replyTo !== this.replyTo)) {
        this.assembler.clear();
        return undefined;
      }
      if (!this.assembler.isComplete()) return undefined;
      return this.assembler.assemble();
    } catch {
      this.assembler.clear();
      return undefined;
    }
  }

  private belongs(part: StructuredAppendRead): boolean {
    try {
      return this.assembler.add(part).result !== 'foreign';
    } catch {
      return false;
    }
  }
}

/** Names the message a code is of, whatever the size of its codes. Undefined if it is of none. */
export function messageOf(read: CodeRead): string | undefined {
  try {
    return readPiece(read.bytes).tag;
  } catch {
    return undefined;
  }
}
