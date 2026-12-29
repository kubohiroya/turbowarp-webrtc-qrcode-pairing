import {prepareZXingModule, readBarcodes} from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import type {CodeRead} from './collect.js';

prepareZXingModule({overrides: {locateFile: () => wasmUrl}});

const POLL_MS = 100;
const MAX_EDGE = 1280;

export class CameraScanner {
  private stream: MediaStream | undefined;
  private generation = 0;
  private readonly canvas = document.createElement('canvas');

  public constructor(private readonly video: HTMLVideoElement) {}

  public get isOpen(): boolean {
    return this.stream !== undefined;
  }

  /** Opens the camera and returns a description of it for the record. */
  public async open(facingMode: string): Promise<string> {
    this.close();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {facingMode, width: {ideal: 1280}, height: {ideal: 720}}
    });
    this.stream = stream;
    this.video.srcObject = stream;
    await this.video.play();
    const facing = stream.getVideoTracks()[0]?.getSettings().facingMode ?? '向き不明';
    return `${facing} ${this.video.videoWidth}×${this.video.videoHeight}`;
  }

  /** Reads codes until `onRead` returns true, or scanning is stopped. */
  public async scan(onRead: (read: CodeRead) => Promise<boolean>): Promise<void> {
    const generation = ++this.generation;
    while (generation === this.generation && this.stream) {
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

  public close(): void {
    this.generation += 1;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
    this.video.srcObject = null;
  }

  private grab(): ImageData | undefined {
    const {videoWidth, videoHeight} = this.video;
    if (!videoWidth || !videoHeight) return undefined;
    const scale = Math.min(1, MAX_EDGE / Math.max(videoWidth, videoHeight));
    this.canvas.width = Math.round(videoWidth * scale);
    this.canvas.height = Math.round(videoHeight * scale);
    const context = this.canvas.getContext('2d', {willReadFrequently: true});
    if (!context) return undefined;
    context.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
    return context.getImageData(0, 0, this.canvas.width, this.canvas.height);
  }
}
