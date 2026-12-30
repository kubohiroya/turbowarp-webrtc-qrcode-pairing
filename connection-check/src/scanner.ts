import {prepareZXingModule, readBarcodes} from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type {CodeRead} from './collect.js';

prepareZXingModule({overrides: {locateFile: () => wasmUrl}});

const POLL_MS = 100;
const MAX_EDGE = 1280;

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
   * Opens a camera in place of the current one and returns a description of it
   * for the record. A running scan goes on with the new camera.
   */
  public async open(facingMode: string): Promise<string> {
    // Phones let a page use only one camera at a time, so the old one goes first.
    this.release();
    const request = this.request;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {facingMode, width: {ideal: 1280}, height: {ideal: 720}}
    });
    if (request !== this.request) {
      for (const track of stream.getTracks()) track.stop();
      throw new DOMException('Camera request was replaced.', 'AbortError');
    }
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    const facing = stream.getVideoTracks()[0]?.getSettings().facingMode ?? '向き不明';
    return `${facing} ${this.video.videoWidth}×${this.video.videoHeight}`;
  }

  /** Reads codes until `onRead` returns true, or scanning is stopped. */
  public async scan(onRead: (read: CodeRead) => Promise<boolean>): Promise<void> {
    const generation = ++this.generation;
    while (generation === this.generation) {
      const image = this.grab();
      if (image) {
        const results = await readBarcodes(image, {formats: ['QRCode'], maxNumberOfSymbols: 16});
        for (const result of results) {
          if (generation !== this.generation) return;
          if (result.isValid && (await onRead(result))) return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  /** Lights the lamp beside the camera for a moment. Returns false where a page cannot use it. */
  public async lamp(milliseconds: number): Promise<boolean> {
    const track = this.stream?.getVideoTracks()[0];
    const abilities = track?.getCapabilities?.() as {torch?: boolean} | undefined;
    if (!track || !abilities?.torch) return false;
    const light = (torch: boolean): Promise<void> =>
      track.applyConstraints({advanced: [{torch} as MediaTrackConstraintSet]});
    try {
      await light(true);
      // A track that is stopped meanwhile puts the lamp out by itself.
      setTimeout(() => void light(false).catch(() => undefined), milliseconds);
      return true;
    } catch {
      return false;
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
