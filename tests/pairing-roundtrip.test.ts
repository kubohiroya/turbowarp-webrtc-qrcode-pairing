import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {PairingController} from '../src/pairing/controller.js';
import {
  carry,
  createClock,
  FakeWebRtc,
  outgoingReads,
  readAt,
  type ClockHarness,
  HEADER_IN_FIRST_CODE
} from './pairing-harness.js';

let harness: ClockHarness;

beforeEach(() => {
  vi.useFakeTimers();
  harness = createClock();
});

afterEach(() => {
  vi.useRealTimers();
});

interface Pair {
  hub: PairingController;
  camera: PairingController;
  hubRtc: FakeWebRtc;
  cameraRtc: FakeWebRtc;
}

function createPair(codeLength: number, caps = {}): Pair {
  const hubRtc = new FakeWebRtc('hub', codeLength);
  const cameraRtc = new FakeWebRtc('camera', codeLength);
  return {
    hubRtc,
    cameraRtc,
    hub: new PairingController({
      enabled: true,
      webrtc: hubRtc,
      clock: harness.clock,
      now: () => 1000,
      runtime: {},
      ...caps
    }),
    camera: new PairingController({
      enabled: true,
      webrtc: cameraRtc,
      clock: harness.clock,
      now: () => 2000,
      runtime: {},
      ...caps
    })
  };
}

describe('offer and answer round trip', () => {
  it('completes a single-part exchange and reports connection separately from transport', async () => {
    const {hub, camera, hubRtc, cameraRtc} = createPair(48, HEADER_IN_FIRST_CODE);

    camera.startAnswerPairing({sessionKey: 'pairing-1', expectedLocalPeerId: ''});
    await hub.startOfferPairing({
      sessionKey: 'pairing-1',
      localPeerId: 'studio',
      remotePeerId: 'cam-A'
    });

    expect(hub.progress('pairing-1').phase).toBe('offer-ready');
    expect(hub.progress('pairing-1').outgoingPartCount).toBe(1);
    expect(camera.progress('pairing-1').phase).toBe('awaiting-offer');

    await carry(camera, 'pairing-1', outgoingReads(hub, 'pairing-1'));
    expect(camera.progress('pairing-1').phase).toBe('answer-ready');

    await carry(hub, 'pairing-1', outgoingReads(camera, 'pairing-1'));
    // The QR transport is finished, but the connection is not established yet.
    expect(hub.progress('pairing-1').phase).toBe('connecting');
    expect(hub.isConnected('pairing-1')).toBe(false);

    hubRtc.connect('cam-A');
    cameraRtc.connect('studio');
    await harness.advance(300);

    expect(hub.progress('pairing-1').phase).toBe('connected');
    expect(camera.progress('pairing-1').phase).toBe('connected');
    expect(hub.isConnected('pairing-1')).toBe(true);

    hub.dispose();
    camera.dispose();
  });

  it('maps peers without requiring both ends to be configured alike', async () => {
    const {hub, camera, hubRtc, cameraRtc} = createPair(48);

    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    await carry(camera, 's', outgoingReads(hub, 's'));
    await carry(hub, 's', outgoingReads(camera, 's'));

    // The hub knows the camera as cam-A; the camera knows the hub as studio.
    expect(hubRtc.acceptedAnswers.map((call) => call.peer)).toEqual(['cam-A']);
    expect(cameraRtc.acceptedOffers.map((call) => call.peer)).toEqual(['studio']);
    expect(camera.progress('s').localPeerId).toBe('cam-A');
    expect(camera.progress('s').remotePeerId).toBe('studio');

    hub.dispose();
    camera.dispose();
  });

  it('splits a message anew, also while the other device is reading it', async () => {
    const {hub, camera} = createPair(1100);
    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    camera.setFineness('s', 20, 'L');
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    const coarse = outgoingReads(hub, 's');
    const text = hub.messageText('s');
    // The header is known by then, so another message would be turned away.
    await carry(camera, 's', coarse.slice(0, coarse.length - 1));

    hub.setFineness('s', 20, 'L');
    const fine = outgoingReads(hub, 's');
    expect(fine.length).toBeLessThan(coarse.length);
    expect(hub.messageText('s')).toBe(text);
    expect(hub.progress('s').outgoingCurrentPart).toBe(0);
    await carry(camera, 's', fine);
    expect(camera.progress('s').phase).toBe('answer-ready');
    // Set before the message was made.
    expect(camera.outgoingSymbols('s').length).toBeLessThanOrEqual(fine.length);
    await carry(hub, 's', outgoingReads(camera, 's'));
    expect(hub.progress('s').phase).toBe('connecting');

    hub.dispose();
    camera.dispose();
  });

  it('goes on with the rest of a message in coarser codes', async () => {
    const {hub, camera, cameraRtc} = createPair(1100);
    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    hub.setFineness('s', 20, 'L');
    const fine = outgoingReads(hub, 's');
    expect(fine).toHaveLength(2);
    await camera.ingestQrRead('s', fine[0]!);

    hub.setFineness('s', 10, 'M', '1000000');
    const rest = outgoingReads(hub, 's');
    await carry(camera, 's', rest.slice(1));
    expect(camera.progress('s')).toMatchObject({
      phase: 'receiving',
      receivedParts: rest.length - 1,
      requiredParts: rest.length,
      missingParts: [1]
    });
    await camera.ingestQrRead('s', rest[0]!);
    expect(camera.progress('s')).toMatchObject({phase: 'answer-ready', missingParts: []});
    expect(cameraRtc.acceptedOffers).toHaveLength(1);

    hub.setFineness('s', 10, 'M');
    expect(outgoingReads(hub, 's').length).toBeGreaterThan(rest.length);
    hub.dispose();
    camera.dispose();
  });

  it('does not count a code that says something else, before or during a message', async () => {
    const {hub, camera} = createPair(1100);
    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    const text = 'TWAH1111112222223';
    const bytes = new TextEncoder().encode(text);
    const other = [
      {text, bytes, structuredAppend: null},
      {text, bytes, structuredAppend: {index: 0, count: 1, parity: 5}},
      {text, bytes, structuredAppend: {index: 0, count: 3, parity: 5}}
    ];
    for (const read of other) await camera.ingestQrRead('s', read).catch(() => undefined);
    expect(camera.progress('s')).toMatchObject({receivedParts: 0, requiredParts: 0, readCount: 0});
    const reads = outgoingReads(hub, 's');
    await camera.ingestQrRead('s', reads[0]!);
    for (const read of other) await camera.ingestQrRead('s', read).catch(() => undefined);
    expect(camera.progress('s')).toMatchObject({receivedParts: 1, requiredParts: reads.length});
    await carry(camera, 's', reads.slice(1));
    expect(camera.progress('s').phase).toBe('answer-ready');
    hub.dispose();
    camera.dispose();
  });

  it('takes the rest of a message from a code that is not part of a sequence', async () => {
    const {hub, camera, cameraRtc} = createPair(1100);
    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    const coarse = outgoingReads(hub, 's');
    await carry(camera, 's', coarse.slice(0, -1));
    hub.setFineness('s', 10, 'M', '1'.repeat(coarse.length - 1) + '0');
    const [last, ...more] = outgoingReads(hub, 's');
    expect(more).toEqual([]);
    await camera.ingestQrRead('s', {...last!, structuredAppend: null});
    expect(cameraRtc.acceptedOffers).toHaveLength(1);
    hub.dispose();
    camera.dispose();
  });

  it('refuses a fineness no QR code has, and keeps the codes', async () => {
    const {hub, camera} = createPair(1100);
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});
    const before = hub.outgoingSymbols('s');
    expect(() => hub.setFineness('s', 41, 'M')).toThrow();
    expect(() => hub.setFineness('s', 10, 'X')).toThrow();
    expect(() => hub.setFineness('s', 1, 'H')).toThrow();
    expect(hub.outgoingSymbols('s')).toBe(before);
    hub.dispose();
    camera.dispose();
  });

  it('carries a multi-part exchange out of order and with duplicates', async () => {
    const {hub, camera} = createPair(1100);

    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});

    const offerTexts = outgoingReads(hub, 's');
    expect(offerTexts.length).toBeGreaterThan(1);

    await camera.ingestQrRead('s', readAt(offerTexts, offerTexts.length - 1));
    const partial = camera.progress('s');
    expect(partial.phase).toBe('receiving');
    expect(partial.requiredParts).toBe(offerTexts.length);
    expect(partial.receivedParts).toBe(1);
    expect(partial.missingParts).toEqual(
      Array.from({length: offerTexts.length - 1}, (_unused, index) => index + 1)
    );

    // A camera reads the same symbol repeatedly; duplicates are normal.
    await camera.ingestQrRead('s', readAt(offerTexts, offerTexts.length - 1));
    await carry(camera, 's', [...offerTexts].reverse());
    expect(camera.progress('s').phase).toBe('answer-ready');
    expect(camera.progress('s').missingParts).toEqual([]);

    await carry(hub, 's', [...outgoingReads(camera, 's')].reverse());
    expect(hub.progress('s').phase).toBe('connecting');

    hub.dispose();
    camera.dispose();
  }, 20_000);

  it('keeps two cameras on separate sessions and peers', async () => {
    const hubRtc = new FakeWebRtc('hub', 48);
    const hub = new PairingController({
      enabled: true,
      webrtc: hubRtc,
      clock: harness.clock,
      now: () => 1000,
      runtime: {},
      ...HEADER_IN_FIRST_CODE
    });
    const cameraA = new PairingController({
      enabled: true,
      webrtc: new FakeWebRtc('camera-a', 48),
      clock: harness.clock,
      now: () => 2000,
      runtime: {},
      ...HEADER_IN_FIRST_CODE
    });
    const cameraB = new PairingController({
      enabled: true,
      webrtc: new FakeWebRtc('camera-b', 48),
      clock: harness.clock,
      now: () => 3000,
      runtime: {},
      ...HEADER_IN_FIRST_CODE
    });

    cameraA.startAnswerPairing({sessionKey: 'x', expectedLocalPeerId: ''});
    cameraB.startAnswerPairing({sessionKey: 'x', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 'a', localPeerId: 'studio', remotePeerId: 'cam-A'});
    await hub.startOfferPairing({sessionKey: 'b', localPeerId: 'studio', remotePeerId: 'cam-B'});

    await carry(cameraA, 'x', outgoingReads(hub, 'a'));
    await carry(cameraB, 'x', outgoingReads(hub, 'b'));

    const answerA = outgoingReads(cameraA, 'x');
    const answerB = outgoingReads(cameraB, 'x');

    // Camera B's answer must not be accepted for camera A's exchange.
    await expect(hub.ingestQrRead('a', readAt(answerB, 0))).rejects.toMatchObject({
      code: 'stale-exchange'
    });

    await carry(hub, 'a', answerA);
    await carry(hub, 'b', answerB);

    expect(hubRtc.acceptedAnswers.map((call) => call.peer)).toEqual(['cam-A', 'cam-B']);
    expect(hubRtc.acceptedAnswers[0]?.code).not.toBe(hubRtc.acceptedAnswers[1]?.code);

    hub.dispose();
    cameraA.dispose();
    cameraB.dispose();
  });

  it('selects parts for display and wraps at the end', async () => {
    const {hub, camera} = createPair(1100);
    camera.startAnswerPairing({sessionKey: 's', expectedLocalPeerId: ''});
    await hub.startOfferPairing({sessionKey: 's', localPeerId: 'studio', remotePeerId: 'cam-A'});

    const total = hub.progress('s').outgoingPartCount;
    expect(hub.progress('s').outgoingCurrentPart).toBe(0);
    expect(hub.selectPart('s', 1)).toContain('<svg');
    expect(hub.progress('s').outgoingCurrentPart).toBe(1);
    hub.selectPart('s', total);
    hub.selectNextPart('s');
    expect(hub.progress('s').outgoingCurrentPart).toBe(1);
    expect(() => hub.selectPart('s', total + 1)).toThrowError(
      expect.objectContaining({code: 'invalid-argument'})
    );

    hub.dispose();
    camera.dispose();
  }, 20_000);
});
