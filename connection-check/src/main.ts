import {Chime, CONNECTED, LEAD_MS, readingNotes} from './chime.js';
import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {createPairingCodes} from '../../src/qr/courier.js';
import type {PairingMessage, QrMessageKind} from '../../src/qr/message.js';
import {MessageCollector} from './collect.js';
import {drawProgress, flash, vibrate} from './feedback.js';
import {parseReaderLink, readerLink} from './link.js';
import {CheckPeer} from './peer.js';
import {formatRecord, type CheckRecord, type Role} from './record.js';
import {CameraScanner, nextCamera, type CameraChoice, type OpenedCamera} from './scanner.js';
import {scene} from './scene.js';
import {copySheet, drawSheet} from './sheet.js';
import {countCandidates} from './signal.js';

/**
 * Device 1 goes through screens 1, 3, 4 and 6, and device 2 through 2, 5 and 7.
 * Each screen asks for one thing, and its number lets the two users tell each other where they are.
 */
type Screen = 1 | 2 | 3 | 4 | 5 | 6 | 7;
const TITLES: Readonly<Record<Screen, string>> = {
  1: '画面①：相手にQRコードを見せて、相手のデバイスで画面②を表示',
  2: '画面②：このデバイスのカメラで画面③のQRコードを撮影',
  3: '画面③：ペアリング用QRコード(A)を表示',
  4: '画面④：ペアリング用QRコード(B)を撮影',
  5: '画面⑤：ペアリング用QRコード(B)を表示',
  6: '画面⑥：',
  7: '画面⑦：'
};
const CODE_INTERVAL_MS = 700;
/** How long 読み取り完了 stays before the next screen. */
const DONE_MS = 1000;
const CONNECT_TIMEOUT_MS = 30_000;

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const status = element('status');
const banner = element('banner');
const progress = element('progress');
const code = element('code');
const codeCount = element('code-count');
const toCamera = element<HTMLButtonElement>('to-camera');
const turn = element<HTMLButtonElement>('turn');
const showSheet = element<HTMLInputElement>('show-sheet');
const copyCodeResult = element('copy-code-result');
const ice = element<HTMLSelectElement>('ice');
const output = element<HTMLTextAreaElement>('record');
const network = element<HTMLInputElement>('network');
const note = element<HTMLTextAreaElement>('note');
const camera = element<HTMLVideoElement>('camera');
const scanner = new CameraScanner(camera);
const chime = new Chime((ready) => {
  element('sound').classList.toggle('ready', ready);
});

let record: CheckRecord | undefined;
let peer: CheckPeer | undefined;
/** All codes this device is showing, as one image. */
let sheet: HTMLCanvasElement | undefined;
let drawCode: (() => void) | undefined;
let codeTimer: ReturnType<typeof setInterval> | undefined;
let connectTimer: ReturnType<typeof setTimeout> | undefined;
let startedAt = 0;
/** Changes when an attempt starts or ends, so that late callbacks of an old one do nothing. */
let attempt = 0;
let attemptsMade = 0;
/** The message ID of the code on screen 3, which the answer has to name. */
let offerId = '';
let link = parseReaderLink(location.href);
/** The camera in use, and the one the user picked, which every later screen keeps. */
let opened: OpenedCamera | undefined;
let chosen: CameraChoice | undefined;

const elapsed = (): number => (performance.now() - startedAt) / 1000;
const wait = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));
const say = (text: string): void => {
  status.textContent = text;
};

function setScreen(screen: Screen, title = ''): void {
  document.body.dataset['screen'] = String(screen);
  element('title').textContent = TITLES[screen] + title;
  if (screen === 1 || screen === 4) element('scene').innerHTML = scene(screen === 1 ? 'you' : 'they');
  banner.hidden = true;
  progress.replaceChildren();
  window.scrollTo(0, 0);
}

function showBanner(text: string, failed = false): void {
  banner.textContent = text;
  banner.classList.toggle('failed', failed);
  banner.hidden = false;
}

function render(): void {
  if (record) output.value = formatRecord(record, network.value, note.value);
}

function clearCodes(): void {
  clearInterval(codeTimer);
  sheet = undefined;
  drawCode = undefined;
  code.replaceChildren();
  codeCount.textContent = '';
}

function stop(): void {
  attempt += 1;
  clearTimeout(connectTimer);
  scanner.close();
  peer?.close();
  peer = undefined;
  clearCodes();
}

function finish(result: CheckRecord['result'], message: string, error?: string): void {
  if (!record) return;
  record.result = result;
  if (error) record.error = error;
  stop();
  const connected = result === 'connected';
  const title = connected ? '接続完了' : result === 'failed' ? '接続できませんでした' : '中止しました';
  setScreen(record.role === 'show' ? 6 : 7, title);
  showBanner(connected ? '接続できました' : title, !connected);
  say(message);
  element('result').hidden = false;
  element<HTMLButtonElement>('again').disabled = false;
  render();
}

function fail(error: unknown): void {
  const reason =
    error instanceof DOMException ? `${error.name}: ${error.message}` : error instanceof Error ? error.message : String(error);
  finish('failed', `理由: ${reason}`, reason);
}

/** A phone is pointed at the other screen; a computer or tablet is faced towards it. */
function defaultCamera(): CameraChoice {
  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
  return {facingMode: phone ? 'environment' : 'user'};
}

async function useCamera(choice: CameraChoice): Promise<OpenedCamera> {
  const next = await scanner.open(choice);
  opened = next;
  chime.unlock();
  camera.classList.toggle('mirror', next.facingMode !== 'environment');
  const devices = await cameraIds();
  turn.hidden = !nextCamera(next, devices);
  const name = {user: '前面カメラ', environment: '背面カメラ'}[next.facingMode ?? ''] ?? next.label;
  turn.textContent = name ? `カメラを切り替える（今：${name}）` : 'カメラを切り替える';
  return next;
}

async function cameraIds(): Promise<string[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(({kind}) => kind === 'videoinput').map(({deviceId}) => deviceId);
}

const describe = ({facingMode, size}: OpenedCamera): string => `${facingMode ?? '向き不明'} ${size}`;

async function openCamera(): Promise<void> {
  if (!record || scanner.isOpen) return;
  try {
    record.camera = `許可・${describe(await useCamera(chosen ?? defaultCamera()))}`;
    record.times.cameraReady ??= elapsed();
  } catch (error) {
    record.camera = `使えない（${error instanceof DOMException ? error.name : '不明'}）`;
    throw error;
  }
}

/** Changes the camera in the middle of a screen, without losing what has been read. */
async function turnCamera(): Promise<void> {
  if (!record || !opened || !scanner.isOpen) return;
  const current = attempt;
  const before = opened;
  turn.disabled = true;
  try {
    const next = nextCamera(before, await cameraIds());
    if (!next || current !== attempt) return;
    record.camera += ` → ${describe(await useCamera(next))}`;
    chosen = next;
  } catch {
    if (current !== attempt) return;
    say('カメラを切り替えられませんでした。元のカメラに戻します。');
    try {
      await useCamera(before.deviceId ? {deviceId: {exact: before.deviceId}} : defaultCamera());
    } catch (error) {
      if (current === attempt) fail(error);
    }
  } finally {
    turn.disabled = false;
    render();
  }
}

/**
 * Tells the user of one code, or of the whole message. The lamp beside the camera is left alone:
 * on an iPhone it stayed on for seconds after it was told to go out.
 */
function signal(all: boolean): void {
  flash(element('flash'), all);
  if (record) record.vibration = vibrate(all);
}

function drawSvg(source: string): void {
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml');
  code.replaceChildren(document.importNode(svg.documentElement, true));
}

/** One code without a Structured Append header, which every camera app can read. */
function showPageLink(): void {
  const address = readerLink(location.href, ice.value === 'stun' ? 'stun' : 'lan');
  const [symbol, ...rest] = createStructuredAppend(address, {level: 'M', maxVersion: 40});
  if (!symbol || rest.length) throw new Error('ページを開く QR を作れませんでした。');
  drawSvg(symbol.toSvg());
  codeCount.textContent = address;
}

async function makeCodes(payload: string, kind: QrMessageKind, reply?: PairingMessage): Promise<string> {
  if (!record || !peer) return '';
  const codes = await createPairingCodes(payload, {
    kind,
    senderPeerId: kind === 'offer' ? 'show' : 'read',
    targetPeerId: kind === 'offer' ? 'read' : 'show',
    maxVersion: record.maxVersion,
    ...(reply ? {replyTo: reply.header.messageId, sessionId: reply.header.sessionId} : {})
  });
  record.ownCodes = codes.svgs.length;
  record.gatheringCompleted = peer.gatheringCompleted;
  record.candidates = countCandidates(peer.localSdp);
  record.times.codeShown = elapsed();
  let index = 0;
  clearCodes();
  if (kind === 'offer') {
    sheet = drawSheet(codes.symbols);
    showSheet.checked = false;
    copyCodeResult.textContent = '';
    // One code is already a whole image.
    element('sheet-option').hidden = codes.svgs.length < 2;
  }
  drawCode = (): void => {
    if (sheet && showSheet.checked) {
      if (sheet.parentNode !== code) code.replaceChildren(sheet);
      codeCount.textContent = `QRコード 全${codes.svgs.length}枚`;
      return;
    }
    drawSvg(codes.svgs[index] ?? '');
    codeCount.textContent = `QRコード${index + 1}/${codes.svgs.length}`;
    index = (index + 1) % codes.svgs.length;
  };
  drawCode();
  if (codes.svgs.length > 1) codeTimer = setInterval(() => drawCode?.(), CODE_INTERVAL_MS);
  render();
  return codes.messageId;
}

async function readMessage(kind: QrMessageKind, replyTo = ''): Promise<PairingMessage | undefined> {
  const collector = new MessageCollector(kind, replyTo);
  let message: PairingMessage | undefined;
  let seen = 0;
  await scanner.scan(async (read) => {
    message = await collector.add(read);
    const {received, required, missing} = collector.progress;
    if (received && record) record.times.firstCodeRead ??= elapsed();
    if (message) {
      drawProgress(progress, required, []);
      showBanner('読み取り完了');
      say(`${required}枚すべて読み取りました。`);
      signal(true);
      void chime.play(readingNotes(required, true));
      if (record) {
        record.readCodes = required;
        record.times.codeRead = elapsed();
        render();
      }
    } else if (received !== seen) {
      drawProgress(progress, required, missing);
      if (received) say(`${required}枚中${received}枚 読み取り成功`);
      if (received > seen) {
        signal(false);
        void chime.play(readingNotes(received, false));
      }
    }
    seen = received;
    return message !== undefined;
  });
  return message;
}

function showConnected(screen: 6 | 7): void {
  setScreen(screen, '接続完了');
  showBanner('接続できました');
  say('つながりました。送受信を確かめています。');
}

function playChime(inMs: number): void {
  const ringing = record;
  void chime.play(CONNECTED, inMs).then((result) => {
    if (ringing) ringing.chime = result;
    render();
  });
}

function createPeer(role: Role, current: number): CheckPeer {
  let measured = false;
  const measure = async (): Promise<void> => {
    if (measured || !record || !peer) return;
    measured = true;
    record.sent = await peer.measure();
    complete();
  };
  const complete = (): void => {
    if (current !== attempt || !record?.sent || !record.peerSent) return;
    record.times.finished = elapsed();
    // One device gives the word, so that both ring at the same moment.
    if (role === 'show') {
      peer?.announceChime(LEAD_MS);
      playChime(LEAD_MS);
    }
    // Leave time for the last message to reach the other device before closing.
    say('送受信を確認しました。');
    setTimeout(() => {
      if (current === attempt) finish('connected', '接続と、双方向の送受信に成功しました。');
    }, 1000);
  };
  return new CheckPeer(record?.ice ?? 'lan', {
    onOpen: () => {
      if (current !== attempt || !record) return;
      clearTimeout(connectTimer);
      record.result = 'connected';
      record.times.connected = elapsed();
      scanner.close();
      if (role === 'read') {
        // The first sign on this side that its own codes were read.
        clearCodes();
        signal(true);
        showConnected(7);
      } else if (document.body.dataset['screen'] === '6') showConnected(6);
      void peer?.selectedPair().then((pair) => {
        if (pair && record) record.selectedPair = pair;
        render();
      });
      // One side at a time, so that the two measurements do not slow each other.
      if (role === 'show') void measure().catch(fail);
    },
    onHello: (userAgent) => {
      if (record) record.peerUserAgent = userAgent;
      render();
    },
    onPeerResult: (speed) => {
      if (current !== attempt || !record) return;
      record.peerSent = speed;
      if (role === 'read') void measure().catch(fail);
      complete();
    },
    onChime: (inMs) => {
      if (current === attempt) playChime(inMs);
    },
    onState: (state) => {
      if (current !== attempt || !record) return;
      if (state === 'failed') fail(new Error('端末同士の通信がつながりませんでした（ICE failed）。'));
      else if ((state === 'disconnected' || state === 'closed') && record.times.connected !== undefined && !record.times.finished) {
        fail(new Error('送受信の確認中に接続が切れました。'));
      }
    }
  });
}

function begin(role: Role): number {
  stop();
  startedAt = performance.now();
  attemptsMade += 1;
  offerId = '';
  element('result').hidden = true;
  element<HTMLButtonElement>('again').disabled = true;
  record = {
    startedAt: new Date(),
    attempt: attemptsMade,
    secondsSinceOpened: startedAt / 1000,
    openedByLink: link !== undefined,
    role,
    ice: 'lan',
    maxVersion: 15,
    cameraBeforeCode: true,
    userAgent: navigator.userAgent,
    camera: '未使用',
    times: {},
    result: 'incomplete'
  };
  readSettings();
  return attempt;
}

/** The settings can be changed until screen 1 is left. */
function readSettings(): void {
  if (!record) return;
  Object.assign(record, {
    ice: ice.value === 'stun' ? 'stun' : 'lan',
    maxVersion: Number(element<HTMLSelectElement>('max-version').value),
    // The reading side always has the camera on before it makes its own code.
    cameraBeforeCode: record.role === 'read' || element<HTMLInputElement>('camera-first').checked
  } satisfies Partial<CheckRecord>);
}

function screen1(): void {
  begin('show');
  setScreen(1);
  say('相手のデバイスのカメラアプリで、このQRコードを読みます。相手が画面②を表示したら、こちらの画面の「次へ」を押してください。');
  showPageLink();
}

async function screen2(): Promise<void> {
  const current = begin('read');
  setScreen(2);
  say('カメラの使用を許可してください。');
  try {
    await openCamera();
    if (current !== attempt) return;
    say('画面③のQRコードを撮影してください。');
    const offer = await readMessage('offer');
    if (current !== attempt || !offer) return;
    peer = createPeer('read', current);
    const [answer] = await Promise.all([peer.acceptOffer(offer.payload), wait(DONE_MS)]);
    if (current !== attempt) return;
    scanner.close();
    setScreen(5);
    say('相手のデバイスの画面③で「QRコード表示を終了してカメラを起動」を押してもらい、このQRコードを相手のカメラに見せてください。');
    await makeCodes(answer, 'answer', offer);
  } catch (error) {
    if (current === attempt) fail(error);
  }
}

async function screen3(): Promise<void> {
  const current = attempt;
  if (!record) return;
  readSettings();
  record.times.pageLinkDone = elapsed();
  clearCodes();
  setScreen(3);
  toCamera.disabled = true;
  try {
    if (record.cameraBeforeCode) {
      // Without this, browsers hide this device's address, and some networks then cannot connect.
      say('カメラの使用を許可してください。カメラは画面④で使います。');
      await openCamera();
      if (current !== attempt) return;
    }
    say('QRコードを作っています。');
    peer = createPeer('show', current);
    const offer = await peer.createOffer();
    if (current !== attempt) return;
    scanner.close();
    offerId = await makeCodes(offer, 'offer');
    if (current !== attempt) return;
    showCodesAgain();
  } catch (error) {
    if (current === attempt) fail(error);
  }
}

function showCodesAgain(): void {
  scanner.close();
  setScreen(3);
  toCamera.disabled = false;
  say('このQRコードを相手のカメラに見せてください。相手が読み終わって画面⑤に変わったら、下のボタンを押して、こちらは画面④に進みます。');
}

async function screen4(): Promise<void> {
  const current = attempt;
  if (!record) return;
  record.times.codeHidden = elapsed();
  setScreen(4);
  say('カメラを起動しています。');
  try {
    await openCamera();
    if (current !== attempt || document.body.dataset['screen'] !== '4') return;
    say('画面⑤のQRコードを撮影してください。');
    const answer = await readMessage('answer', offerId);
    if (current !== attempt || !answer) return;
    scanner.close();
    connectTimer = setTimeout(
      () => fail(new Error(`${CONNECT_TIMEOUT_MS / 1000} 秒待ってもつながりませんでした。`)),
      CONNECT_TIMEOUT_MS
    );
    await Promise.all([peer?.acceptAnswer(answer.payload), wait(DONE_MS)]);
    if (current !== attempt) return;
    clearCodes();
    if (record.times.connected !== undefined) showConnected(6);
    else {
      setScreen(6, '接続中');
      say('相手のデバイスとつないでいます。');
    }
  } catch (error) {
    // Going back to screen 3 closes the camera, which ends a request for it.
    if (current === attempt && document.body.dataset['screen'] === '4') fail(error);
  }
}

for (const touch of ['pointerup', 'keydown']) addEventListener(touch, () => chime.unlock(), {capture: true});
element('next').addEventListener('click', () => void screen3());
element('read').addEventListener('click', () => void screen2());
toCamera.addEventListener('click', () => void screen4());
element('back').addEventListener('click', () => {
  // Once everything is read, screen 6 is about to come.
  if (record?.times.codeRead === undefined) showCodesAgain();
});
element('stop').addEventListener('click', () => finish('incomplete', 'もう一度試すには、画面①に戻ってください。', '利用者が中止'));
element('again').addEventListener('click', () => {
  // Otherwise a reload would open screen 2 again.
  history.replaceState(null, '', location.pathname + location.search);
  link = undefined;
  screen1();
});
turn.addEventListener('click', () => void turnCamera());
ice.addEventListener('change', showPageLink);
showSheet.addEventListener('change', () => drawCode?.());
element('copy-code').addEventListener('click', async () => {
  if (!sheet) return;
  try {
    await copySheet(sheet);
    copyCodeResult.textContent = 'コピーしました。';
  } catch {
    copyCodeResult.textContent = 'コピーできませんでした。撮影して渡してください。';
  }
});
network.addEventListener('input', render);
note.addEventListener('input', render);
element('copy').addEventListener('click', async () => {
  const result = element('copy-result');
  try {
    await navigator.clipboard.writeText(output.value);
    result.textContent = 'コピーしました。';
  } catch {
    output.focus();
    output.select();
    result.textContent = 'コピーできませんでした。選択した文字を手でコピーしてください。';
  }
});

if (link) {
  ice.value = link.ice;
  void screen2();
} else {
  screen1();
}
