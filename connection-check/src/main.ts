import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {createPairingCodes} from '../../src/qr/courier.js';
import type {PairingMessage, QrMessageKind} from '../../src/qr/message.js';
import {MessageCollector} from './collect.js';
import {drawProgress, flash, vibrate} from './feedback.js';
import {parseReaderLink, readerLink} from './link.js';
import {CheckPeer} from './peer.js';
import {formatRecord, type CheckRecord, type Role} from './record.js';
import {CameraScanner} from './scanner.js';
import {copySheet, drawSheet} from './sheet.js';
import {countCandidates} from './signal.js';

const CODE_INTERVAL_MS = 700;
const LAMP_MS = 100;
const CONNECT_TIMEOUT_MS = 30_000;

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const status = element('status');
const banner = element('banner');
const progress = element('progress');
const code = element('code');
const codeCount = element('code-count');
const share = element('share');
const showSheet = element<HTMLInputElement>('show-sheet');
const copyCodeResult = element('copy-code-result');
const facing = element<HTMLSelectElement>('facing');
const output = element<HTMLTextAreaElement>('record');
const network = element<HTMLInputElement>('network');
const note = element<HTMLTextAreaElement>('note');
const swap = element('swap');
const camera = element<HTMLVideoElement>('camera');
const scanner = new CameraScanner(camera);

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
const link = parseReaderLink(location.href);
/** The camera the user picked, which every later attempt keeps. */
let chosenFacing: string | undefined;

const elapsed = (): number => (performance.now() - startedAt) / 1000;
const say = (text: string): void => {
  status.textContent = text;
};

/** What the screen gives the most room to. */
function setView(view: 'page' | 'camera' | 'code' | 'none'): void {
  document.body.dataset['view'] = view;
  swap.textContent = view === 'camera' ? '自分の QR を見せる' : '相手の QR を読む';
}

/** A phone or tablet that reads first is pointed at the other screen, so its back camera is the one to use. */
function defaultFacing(role: Role): string {
  return role === 'read' && matchMedia('(pointer: coarse)').matches ? 'environment' : 'user';
}

function render(): void {
  if (record) output.value = formatRecord(record, network.value, note.value);
}

function clearCodes(): void {
  code.classList.remove('done');
  clearInterval(codeTimer);
  sheet = undefined;
  drawCode = undefined;
  share.hidden = true;
  code.replaceChildren();
  codeCount.textContent = '';
}

function stop(): void {
  attempt += 1;
  banner.hidden = true;
  progress.replaceChildren();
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
  document.body.dataset['step'] = 'done';
  if (result === 'connected') showBanner('接続できました');
  say(message);
  render();
}

function fail(error: unknown): void {
  const reason =
    error instanceof DOMException ? `${error.name}: ${error.message}` : error instanceof Error ? error.message : String(error);
  finish('failed', `できませんでした: ${reason}`, reason);
}

function showBanner(text: string): void {
  banner.textContent = text;
  banner.hidden = false;
}

/** Tells the user of one code, or of the whole message, in every way this device allows. */
function signal(all: boolean): void {
  flash(element('flash'), all);
  if (record) record.vibration = vibrate(all);
  if (!all) return;
  const current = record;
  void scanner.lamp(LAMP_MS).then((lit) => {
    if (!current) return;
    current.lamp = lit ? '使えた' : '使えない';
    render();
  });
}

/** The other device has read this one's codes, so they need not be held up any longer. */
function endCodes(): void {
  clearCodes();
  code.classList.add('done');
  code.textContent = '相手の読み取り完了';
  codeCount.textContent = 'もう見せなくて大丈夫です';
}

async function useCamera(mode: string): Promise<string> {
  const description = await scanner.open(mode);
  camera.classList.toggle('mirror', mode === 'user');
  return description;
}

/** Changes the camera in the middle of an attempt, without losing what has been read. */
async function switchCamera(): Promise<void> {
  chosenFacing = facing.value;
  if (!record || !scanner.isOpen) return;
  const current = attempt;
  const next = facing.value;
  facing.disabled = true;
  try {
    record.camera += ` → ${await useCamera(next)}`;
  } catch {
    if (current !== attempt) return;
    const previous = next === 'user' ? 'environment' : 'user';
    facing.value = previous;
    chosenFacing = previous;
    say('カメラを切り替えられませんでした。元のカメラに戻します。');
    try {
      await useCamera(previous);
    } catch (error) {
      if (current === attempt) fail(error);
    }
  } finally {
    facing.disabled = false;
    render();
  }
}

async function openCamera(): Promise<void> {
  if (!record || scanner.isOpen) return;
  say('カメラの使用を許可してください。');
  try {
    record.camera = `許可・${await useCamera(facing.value)}`;
    record.times.cameraReady = elapsed();
  } catch (error) {
    record.camera = `使えない（${error instanceof DOMException ? error.name : '不明'}）`;
    throw error;
  }
}

function drawSvg(source: string): void {
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml');
  code.replaceChildren(document.importNode(svg.documentElement, true));
}

/** Lets the second device open this page with its ordinary camera app, until the user moves on. */
async function showPageLink(ice: CheckRecord['ice']): Promise<void> {
  const address = readerLink(location.href, ice);
  // One code without a Structured Append header, which every camera app can read.
  const [symbol, ...rest] = createStructuredAppend(address, {level: 'M', maxVersion: 40});
  if (!symbol || rest.length) throw new Error('ページを開く QR を作れませんでした。');
  drawSvg(symbol.toSvg());
  codeCount.textContent = address;
  say('2台目のカメラアプリでこの QR を読み、ページを開いてください。');
  await new Promise<void>((resolve) => {
    element('next').onclick = () => resolve();
  });
}

async function showCodes(
  payload: string,
  kind: QrMessageKind,
  reply?: PairingMessage
): Promise<string> {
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
  const draw = (): void => {
    if (sheet && showSheet.checked) {
      if (sheet.parentNode !== code) code.replaceChildren(sheet);
      codeCount.textContent = `全 ${codes.svgs.length} 枚`;
      return;
    }
    drawSvg(codes.svgs[index] ?? '');
    codeCount.textContent = `${index + 1} / ${codes.svgs.length} 枚目`;
    index = (index + 1) % codes.svgs.length;
  };
  if (kind === 'offer') {
    sheet = drawSheet(codes.symbols);
    showSheet.checked = false;
    copyCodeResult.textContent = '';
    // One code is already a whole image.
    element('sheet-option').hidden = codes.svgs.length < 2;
    share.hidden = false;
  }
  drawCode = draw;
  draw();
  if (codes.svgs.length > 1) codeTimer = setInterval(draw, CODE_INTERVAL_MS);
  render();
  return codes.messageId;
}

async function readMessage(kind: QrMessageKind, replyTo = ''): Promise<PairingMessage | undefined> {
  const collector = new MessageCollector(kind, replyTo);
  let seen = 0;
  let message: PairingMessage | undefined;
  await scanner.scan(async (read) => {
    message = await collector.add(read);
    const {received, required} = collector.progress;
    if (received && record && record.times.firstCodeRead === undefined) {
      record.times.firstCodeRead = elapsed();
      // The other device has moved on to its own code, so this one's is no longer needed.
      setView('camera');
      if (kind === 'answer') endCodes();
    }
    if (received !== seen) {
      drawProgress(progress, received, required);
      if (received > seen && !message) signal(false);
      seen = received;
    }
    if (message) {
      drawProgress(progress, required, required);
      showBanner('読み取り完了');
      signal(true);
    } else if (required) {
      say(`${kind === 'answer' ? '相手は読み終えました。' : ''}相手の QR を読んでいます。そのまま動かさないでください。`);
    }
    if (message && record) {
      record.readCodes = required;
      record.times.codeRead = elapsed();
      render();
    }
    return message !== undefined;
  });
  return message;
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
      clearCodes();
      setView('none');
      progress.replaceChildren();
      // For the reading side this is the first sign that its own codes were read.
      if (role === 'read') {
        showBanner('相手の読み取り完了');
        signal(true);
      }
      record.result = 'connected';
      record.times.connected = elapsed();
      scanner.close();
      say('つながりました。もう画面を見せなくて大丈夫です。送受信を確かめています。');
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
    onState: (state) => {
      if (current !== attempt || !record) return;
      if (state === 'failed') fail(new Error('端末同士の通信がつながりませんでした（ICE failed）。'));
      else if ((state === 'disconnected' || state === 'closed') && record.times.connected !== undefined && !record.times.finished) {
        fail(new Error('送受信の確認中に接続が切れました。'));
      }
    }
  });
}

function waitForConnection(): void {
  connectTimer = setTimeout(
    () => fail(new Error(`${CONNECT_TIMEOUT_MS / 1000} 秒待ってもつながりませんでした。`)),
    CONNECT_TIMEOUT_MS
  );
}

async function start(role: Role): Promise<void> {
  stop();
  const current = attempt;
  startedAt = performance.now();
  attemptsMade += 1;
  record = {
    startedAt: new Date(),
    attempt: attemptsMade,
    secondsSinceOpened: startedAt / 1000,
    openedByLink: link !== undefined,
    role,
    ice: element<HTMLSelectElement>('ice').value === 'stun' ? 'stun' : 'lan',
    maxVersion: Number(element<HTMLSelectElement>('max-version').value),
    // The reading side always has the camera on before it makes its own code.
    cameraBeforeCode: role === 'read' || element<HTMLInputElement>('camera-first').checked,
    userAgent: navigator.userAgent,
    camera: '未使用',
    times: {},
    result: 'incomplete'
  };
  document.body.dataset['step'] = 'running';
  document.body.dataset['role'] = role;
  facing.value = chosenFacing ?? defaultFacing(role);
  setView(role === 'show' ? 'page' : 'camera');
  window.scrollTo(0, 0);
  render();
  try {
    if (role === 'show') {
      await showPageLink(record.ice);
      if (current !== attempt) return;
      record.times.pageLinkDone = elapsed();
      clearCodes();
      setView('code');
    }
    if (record.cameraBeforeCode) await openCamera();
    if (current !== attempt) return;
    peer = createPeer(role, current);
    if (role === 'show') {
      say('接続情報を作っています。');
      const offerId = await showCodes(await peer.createOffer(), 'offer');
      if (current !== attempt) return;
      await openCamera();
      say('この QR を相手に見せてください。相手に QR が出たら、カメラで読み取ってください。');
      const answer = await readMessage('answer', offerId);
      if (current !== attempt || !answer) return;
      say('もうカメラに向けなくて大丈夫です。つないでいます。');
      waitForConnection();
      await peer.acceptAnswer(answer.payload);
    } else {
      say('相手の QR をカメラに写してください。');
      const offer = await readMessage('offer');
      if (current !== attempt || !offer) return;
      say('返事の QR を作っています。');
      await showCodes(await peer.acceptOffer(offer.payload), 'answer', offer);
      if (current !== attempt) return;
      setView('code');
      window.scrollTo(0, 0);
      progress.replaceChildren();
      say('次は、この QR を相手のカメラに見せてください。');
    }
  } catch (error) {
    if (current === attempt) fail(error);
  }
}

element('show').addEventListener('click', () => void start('show'));
element('read').addEventListener('click', () => void start('read'));
element('stop').addEventListener('click', () => finish('incomplete', 'やめました。', '利用者が中止'));
facing.addEventListener('change', () => void switchCamera());
swap.addEventListener('click', () => {
  setView(document.body.dataset['view'] === 'camera' ? 'code' : 'camera');
  window.scrollTo(0, 0);
});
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
  try {
    await navigator.clipboard.writeText(output.value);
    say('記録をコピーしました。');
  } catch {
    output.focus();
    output.select();
    say('コピーできませんでした。選択した文字を手でコピーしてください。');
  }
});

if (link) {
  element<HTMLSelectElement>('ice').value = link.ice;
  void start('read');
}
