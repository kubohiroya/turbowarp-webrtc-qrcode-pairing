/**
 * Error contract shared by the QR transport layer and the pairing domain.
 *
 * Messages must never contain SDP, ICE details, pairing codes, or QR payload
 * fragments: callers surface them to project authors and diagnostics.
 */
export type PairingErrorCode =
  // Feature flag and external dependencies.
  | 'feature-disabled'
  | 'webrtc-capability-missing'
  | 'qr-decoder-missing'
  | 'camera-unavailable'
  | 'renderer-unavailable'
  // Transport format and integrity.
  | 'invalid-json'
  | 'unsupported-protocol'
  | 'invalid-envelope'
  | 'message-too-large'
  | 'too-many-parts'
  | 'message-mismatch'
  | 'conflicting-part'
  | 'missing-parts'
  | 'length-mismatch'
  // Exchange identity.
  | 'unknown-session'
  | 'stale-exchange'
  | 'unexpected-kind'
  | 'peer-mismatch'
  | 'reply-mismatch'
  | 'already-accepted'
  // Lifecycle.
  | 'session-limit'
  | 'session-exists'
  | 'no-session'
  | 'invalid-argument'
  | 'timeout'
  | 'cancelled'
  | 'webrtc-rejected';

export class QrPairingError extends Error {
  public readonly code: PairingErrorCode;

  public constructor(code: PairingErrorCode, message: string, options?: {cause?: unknown}) {
    super(message, options);
    this.name = 'QrPairingError';
    this.code = code;
  }
}

/**
 * For an extension that this one works with. TurboWarp saves and loads only the extensions of which a project uses
 * a block, so one that was there while the project was made may be gone when it is opened again.
 */
export function notInProject(name: string, example = ''): string {
  return (
    `${name} is not loaded. TurboWarp loads an extension with a project only if the project uses one of its blocks: ` +
    `add ${name} and leave one of its blocks in a script${example && `, for example ${example}`}.`
  );
}
