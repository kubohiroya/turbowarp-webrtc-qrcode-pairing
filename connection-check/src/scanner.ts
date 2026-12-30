import {prepareZXingModule, readBarcodes} from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type {CodeRead} from './collect.js';

prepareZXingModule({overrides: {locateFile: () => wasmUrl}});

const POLL_MS = 100;
const MAX_EDGE = 1280;

export type CameraChoice = {facingMode: 'user' | 'environment'} | {deviceId: {exact: string}};

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** A code with its corners, in pixels of a picture of the given size. */
export interface SeenCode extends CodeRead {
  readonly corners: readonly Point[];
  readonly width: number;
  readonly height: number;
}

export interface OpenedCamera {
  /** Phones and tablets tell which way a camera faces; computers usually do not. */
  readonly facingMode: string | undefined;
  readonly deviceId: string | undefined;
  /** May hold a person's name, such as that of a phone used as a camera, so it is never recorded. */
  readonly label: string;
  readonly size: string;
}

/** The camera after the current one: the other way round on a phone, the next in the list on a computer. */
export function nextCamera(current: OpenedCamera, devices: readonly string[]): CameraChoice | undefined {
  if (devices.length < 2) return undefined;
  if (current.facingMode === 'user' || current.facingMode === 'environment') {
    return {facingMode: current.facingMode === 'user' ? 'environment' : 'user'};
  }
  const next = devices[(devices.indexOf(current.deviceId ?? '') + 1) % devices.length];
  return next ? {deviceId: {exact: next}} : undefined;
}

export class CameraScanner {
  private stream: MediaStream | undefined;
  /** Changes when a scan starts or the scanner closes. */
  private generation = 0;
  /** Changes when a camera is asked for or closed, so that one granted too late is let go. */
  private request = 0;
  private readonly canvas = document.createElement('canvas');

  public constructor(private readonly video: HTMLVideoElement) {}

  public get isOpen(): boolean {
    return this.stream !== undefined;
  }

  /**
   * Opens a camera in place of the current one. A running scan goes on with the new camera.
   */
  public async open(choice: CameraChoice): Promise<OpenedCamera> {
    // Phones let a page use only one camera at a time, so the old one goes first.
    this.release();
    const request = this.request;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {...choice, width: {ideal: 1280}, height: {ideal: 720}}
    });
    if (request !== this.request) {
      for (const track of stream.getTracks()) track.stop();
      throw new DOMException('Camera request was replaced.', 'AbortError');
    }
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    const track = stream.getVideoTracks()[0];
    const {facingMode, deviceId} = track?.getSettings() ?? {};
    return {
      facingMode,
      deviceId,
      label: track?.label ?? '',
      size: `${this.video.videoWidth}×${this.video.videoHeight}`
    };
  }

  /** Reads codes until `onRead` returns true, or scanning is stopped. */
  public async scan(onRead: (read: SeenCode) => Promise<boolean>): Promise<void> {
    const generation = ++this.generation;
    while (generation === this.generation) {
      const image = this.grab();
      if (image) {
        const results = await readBarcodes(image, {formats: ['QRCode'], maxNumberOfSymbols: 16});
        for (const result of results) {
          if (generation !== this.generation) return;
          if (!result.isValid) continue;
          const {topLeft, topRight, bottomRight, bottomLeft} = result.position;
          const seen: SeenCode = {
            bytes: result.bytes,
            sequenceIndex: result.sequenceIndex,
            sequenceSize: result.sequenceSize,
            sequenceId: result.sequenceId,
            corners: [topLeft, topRight, bottomRight, bottomLeft],
            width: image.width,
            height: image.height
          };
          if (await onRead(seen)) return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  public close(): void {
    this.generation += 1;
    this.release();
  }

  private release(): void {
    this.request += 1;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
    this.video.srcObject = null;
  }

  private grab(): ImageData | undefined {
    const {videoWidth, videoHeight} = this.video;
    if (!this.stream || !videoWidth || !videoHeight) return undefined;
    const scale = Math.min(1, MAX_EDGE / Math.max(videoWidth, videoHeight));
    this.canvas.width = Math.round(videoWidth * scale);
    this.canvas.height = Math.round(videoHeight * scale);
    const context = this.canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return undefined;
    context.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
    return context.getImageData(0, 0, this.canvas.width, this.canvas.height);
  }
}
