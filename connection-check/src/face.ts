import {createCheckedPeer} from './checked-peer.js';
import {Chime, CONNECTED, readingNotes} from './chime.js';
import {drawProgress, flash, vibrate} from './feedback.js';
import {FaceHandshake} from './handshake.js';
import type {CheckPeer} from './peer.js';
import {formatRecord, type CheckRecord} from './record.js';
import {faceScene} from './scene.js';
import {CameraScanner, nextCamera, type OpenedCamera, type SeenCode} from './scanner.js';
import {countCandidates} from './signal.js';
import {labelTurnButton} from './turn-button.js';

type Step = 'ready' | 'aligning' | 'exchanging' | 'done';

const CONNECT_TIMEOUT_MS = 30_000;
/** Narrower than this share of the picture, a code is hard to read. */
const SMALL = 0.12;
/** The code can be made smaller, for a camera that sees less than the other one, in percent. */
const SIZE = {least: 30, most: 100, step: 10};

const element = <T extends Element = HTMLElement>(id: string): T => document.getElementById(id) as unknown as T;
const status = element('status');
const banner = element('banner');
const code = element('code');
const outline = element<SVGSVGElement>('outline');
const progress = element('progress');
const turn = element<HTMLButtonElement>('turn');
const back = element<HTMLButtonElement>('back');
const go = element<HTMLButtonElement>('go');
const output = element<HTMLTextAreaElement>('record');
const network = element<HTMLInputElement>('network');
const note = element<HTMLTextAreaElement>('note');
const video = element<HTMLVideoElement>('camera');
const scanner = new CameraScanner(video);
// This page always starts with a tap, which is what browsers ask for before they let it sound.
const chime = new Chime();

let record: CheckRecord | undefined;
let peer: CheckPeer | undefined;
let handshake: FaceHandshake | undefined;
let opened: OpenedCamera | undefined;
let ticking: ReturnType<typeof setInterval> | undefined;
let connectTimer: ReturnType<typeof setTimeout> | undefined;
let wakeLock: WakeLockSentinel | undefined;
let startedAt = 0;
/** Changes when an attempt starts or ends, so that late callbacks of an old one do nothing. */
let attempt = 0;
let attemptsMade = 0;
let tooSmall = false;
/** Kept from one attempt to the next, as the two devices stay the same. */
let size = SIZE.most;

const elapsed = (): number => (performance.now() - startedAt) / 1000;
const page = (): string => location.href;

function setStep(step: Step, title: string, text: string): void {
  document.body.dataset['step'] = step;
  element('title').textContent = title;
  back.title = step === 'ready' ? 'つなぎ方を選ぶ画面に戻る' : 'はじめの画面に戻る';
  back.setAttribute('aria-label', back.title);
  status.textContent = text;
  banner.hidden = true;
  window.scrollTo(0, 0);
}

function resize(change: number): void {
  size = Math.min(SIZE.most, Math.max(SIZE.least, size + change));
  code.style.setProperty('--size', String(size / 100));
  element('percent').textContent = `${size}%`;
  element<HTMLButtonElement>('smaller').disabled = size === SIZE.least;
  element<HTMLButtonElement>('larger').disabled = size === SIZE.most;
  if (record) record.codeSize = size;
}

function showBanner(text: string, failed = false): void {
  banner.textContent = text;
  banner.classList.toggle('failed', failed);
  banner.hidden = false;
}

/** Nothing is running, and nothing of an earlier attempt is shown. */
function ready(): void {
  stop();
  element('start').textContent = 'はじめる';
  setStep('ready', '2台を向かい合わせに置く', '2台の両方でこのページを開き、それぞれ「はじめる」を押してから、キーボードが内側になるように向かい合わせます。画面は倒さず、まっすぐ立ててください。');
}

function render(): void {
  if (record) output.value = formatRecord(record, network.value, note.value);
}

function stop(): void {
  attempt += 1;
  clearInterval(ticking);
  clearTimeout(connectTimer);
  handshake?.stop();
  scanner.close();
  peer?.close();
  peer = undefined;
  code.replaceChildren();
  outline.replaceChildren();
  progress.replaceChildren();
  void wakeLock?.release().catch(() => undefined);
  wakeLock = undefined;
}

function finish(result: 'connected' | 'failed', text: string, error?: string): void {
  if (!record) return;
  record.result = result;
  if (error) record.error = error;
  stop();
  const connected = result === 'connected';
  const title = connected ? '接続できました' : '接続できませんでした';
  setStep('done', '接続', text);
  showBanner(title, !connected);
  element('start').textContent = 'もう一度はじめる';
  render();
}

function fail(error: unknown): void {
  const reason =
    error instanceof DOMException ? `${error.name}: ${error.message}` : error instanceof Error ? error.message : String(error);
  finish('failed', `理由: ${reason}`, reason);
}

async function openCamera(choice: Parameters<CameraScanner['open']>[0]): Promise<void> {
  opened = await scanner.open(choice);
  element('view').classList.toggle('mirror', opened.facingMode !== 'environment');
  turn.hidden = !nextCamera(opened, await cameraIds());
  labelTurnButton(turn, opened);
  if (record) record.camera = `許可・${opened.facingMode ?? '向き不明'} ${opened.size}`;
}

async function cameraIds(): Promise<string[]> {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter(({kind}) => kind === 'videoinput').map(({deviceId}) => deviceId);
}

/** Where the other device should be, and where its code is now. */
function drawOutline(seen: SeenCode | undefined): void {
  const {width, height} = seen ?? {width: video.videoWidth || 1280, height: video.videoHeight || 720};
  outline.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const side = Math.min(width, height) * 0.9;
  const points = seen?.corners.map(({x, y}) => `${x},${y}`).join(' ');
  outline.innerHTML =
    `<rect x="${(width - side) / 2}" y="${(height - side) / 2}" width="${side}" height="${side}" rx="24"/>` +
    (points ? `<polygon points="${points}"/>` : '');
}

/** Follows the handshake: what to show, and what the user can do about it. */
function update(): void {
  if (!handshake || !record) return;
  const {phase, lost, sees, isSeen, ready, remainingMs} = handshake;
  go.disabled = !isSeen || ready;
  element('i-see').classList.toggle('done', sees);
  element('they-see').classList.toggle('done', isSeen);
  if (phase === 'aligning' || lost) {
    setStep(
      'aligning',
      lost ? '位置がずれました' : '位置を合わせる',
      sees && isSeen
        ? ready
          ? '始めます。そのまま動かさないでください。'
          : `互いに読めています。どちらか1台で「接続を開始」を押してください。押さなくても、あと${Math.ceil(remainingMs / 1000)}秒で始まります。`
        : lost && !sees
          ? '相手のQRコードが見えなくなりました。向かい合わせに戻すと、続きから始めます。'
          : tooSmall && sees
            ? '相手のQRコードが小さく映っています。2台を近づけるか、相手の画面の「＋」で大きくしてください。'
            : sees
              ? 'こちらは相手を読めました。この画面が相手のカメラに映るように、向きを合わせてください。'
              : '2台を向かい合わせ、相手のQRコードが点線の枠に入るようにしてください。はみ出すときは、相手の画面の「−」で小さくします。'
    );
    return;
  }
  record.times.aligned ??= elapsed();
  setStep('exchanging', '自動でつないでいます。そのまま動かさずにお待ちください。', '');
}

async function start(): Promise<void> {
  stop();
  const current = attempt;
  chime.unlock();
  startedAt = performance.now();
  attemptsMade += 1;
  tooSmall = false;
  record = {
    startedAt: new Date(),
    attempt: attemptsMade,
    secondsSinceOpened: startedAt / 1000,
    openedByLink: location.hash.length > 1,
    face: true,
    role: 'show',
    ice: 'lan',
    maxVersion: Number(element<HTMLSelectElement>('max-version').value),
    cameraBeforeCode: true,
    userAgent: navigator.userAgent,
    camera: '未使用',
    lost: 0,
    codeSize: size,
    times: {},
    result: 'incomplete'
  };
  const mine = record;
  setStep('aligning', '位置を合わせる', 'カメラの使用を許可してください。');
  drawOutline(undefined);
  for (const id of ['i-see', 'they-see']) element(id).classList.remove('done');
  try {
    await openCamera({facingMode: 'user'});
  } catch (error) {
    if (current !== attempt) return;
    mine.camera = `使えない（${error instanceof DOMException ? error.name : '不明'}）`;
    return fail(error);
  }
  if (current !== attempt) return;
  mine.times.cameraReady = elapsed();
  void navigator.wakeLock?.request('screen').then(
    (lock) => {
      if (current === attempt) wakeLock = lock;
      else void lock.release();
    },
    () => undefined
  );
  const link = (): CheckPeer => {
    if (!handshake) throw new Error('手順が始まっていません。');
    mine.role = handshake.role;
    peer = createCheckedPeer({
      record: mine,
      elapsed,
      current: () => current === attempt,
      onOpen: () => {
        clearTimeout(connectTimer);
        clearInterval(ticking);
        handshake?.stop();
        scanner.close();
        setStep('done', '接続', 'つながりました。送受信を確かめています。');
        showBanner('接続できました');
        flash(element('flash'), true);
        mine.vibration = vibrate(true);
        render();
      },
      onMeasured: () => {
        setTimeout(() => {
          if (current === attempt) finish('connected', '接続と、双方向の送受信に成功しました。');
        }, 1000);
      },
      onChime: (inMs) =>
        void chime.play(CONNECTED, inMs).then((result) => {
          mine.chime = result;
          render();
        }),
      onUpdate: render,
      onFail: (error) => {
        if (current === attempt) fail(error);
      }
    });
    return peer;
  };
  let wasLost = false;
  handshake = new FaceHandshake({
    page: page(),
    maxVersion: mine.maxVersion,
    createOffer: () => link().createOffer(),
    acceptOffer: (payload) => link().acceptOffer(payload),
    acceptAnswer: async (payload) => peer?.acceptAnswer(payload),
    show: ({svg}) => {
      const drawn = new DOMParser().parseFromString(svg, 'image/svg+xml');
      code.replaceChildren(document.importNode(drawn.documentElement, true));
    },
    onChange: () => {
      if (current !== attempt || !handshake) return;
      if (handshake.lost && !wasLost) mine.lost = (mine.lost ?? 0) + 1;
      if (!handshake.sees) drawOutline(undefined);
      wasLost = handshake.lost;
      update();
      if (handshake.phase === 'connecting') {
        clearTimeout(connectTimer);
        connectTimer = setTimeout(
          () => fail(new Error(`${CONNECT_TIMEOUT_MS / 1000} 秒待ってもつながりませんでした。`)),
          CONNECT_TIMEOUT_MS
        );
      }
    },
    onCodes: (codes) => {
      mine.ownCodes = codes.svgs.length;
      mine.times.codeShown = elapsed();
      mine.gatheringCompleted = peer?.gatheringCompleted ?? false;
      mine.candidates = countCandidates(peer?.localSdp ?? '');
    },
    onRead: (received, required, whole) => {
      mine.times.firstCodeRead ??= elapsed();
      drawProgress(progress, required, Array.from({length: required - received}, (_, index) => received + index));
      flash(element('flash'), whole);
      mine.vibration = vibrate(whole);
      void chime.play(readingNotes(received, whole));
      if (whole) {
        mine.readCodes = required;
        mine.times.codeRead = elapsed();
      }
    },
    onRestart: () => void start(),
    onError: (error) => {
      if (current === attempt) fail(error);
    }
  });
  update();
  let seconds = 0;
  ticking = setInterval(() => {
    handshake?.tick();
    const left = Math.ceil((handshake?.isSeen ? handshake.remainingMs : 0) / 1000);
    if (left === seconds) return;
    seconds = left;
    if (left) update();
  }, 50);
  try {
    await scanner.scan(async (seen) => {
      if (document.body.dataset['step'] === 'aligning') {
        drawOutline(seen);
        const small = Math.abs((seen.corners[1]?.x ?? 0) - (seen.corners[0]?.x ?? 0)) < seen.width * SMALL;
        if (small !== tooSmall) {
          tooSmall = small;
          update();
        }
      }
      await handshake?.see(seen);
      return current !== attempt;
    });
  } catch (error) {
    if (current === attempt) fail(error);
  }
}

async function turnCamera(): Promise<void> {
  if (!opened) return;
  const current = attempt;
  const before = opened;
  turn.disabled = true;
  try {
    const next = nextCamera(before, await cameraIds());
    if (next && current === attempt) await openCamera(next);
  } catch {
    if (current !== attempt) return;
    try {
      await openCamera(before.deviceId ? {deviceId: {exact: before.deviceId}} : {facingMode: 'user'});
    } catch (error) {
      if (current === attempt) fail(error);
    }
  } finally {
    turn.disabled = false;
  }
}

element('start').addEventListener('click', () => void start());
back.addEventListener('click', () => {
  if (document.body.dataset['step'] === 'ready') location.href = '../';
  else ready();
});
// Another camera, or a phone that was turned round.
video.addEventListener('resize', () => drawOutline(undefined));
go.addEventListener('click', () => handshake?.request());
/** The last move of the focus was made with the keyboard. A browser's own :focus-visible turns true with any key. */
let tabbed = false;
addEventListener('pointerdown', () => (tabbed = false), {capture: true});
for (const type of ['keydown', 'keyup'] as const) {
  addEventListener(type, (event) => {
    if (event.code === 'Tab') tabbed = true;
    if (event.code !== 'Space' || document.body.dataset['step'] !== 'aligning') return;
    // A button reached with the keyboard keeps its own meaning.
    if (tabbed && document.activeElement instanceof HTMLButtonElement && document.activeElement !== go) return;
    event.preventDefault();
    if (type === 'keydown' && !event.repeat) handshake?.request();
  });
}
element('smaller').addEventListener('click', () => resize(-SIZE.step));
element('larger').addEventListener('click', () => resize(SIZE.step));
turn.addEventListener('click', () => void turnCamera());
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

element('scene').innerHTML = faceScene();
ready();
