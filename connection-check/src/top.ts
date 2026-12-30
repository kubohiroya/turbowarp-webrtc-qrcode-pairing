import {createStructuredAppend} from '@kubohiroya/qrcode-structured-append';
import {translatePage} from './i18n.js';
import {faceScene, scene} from './scene.js';

translatePage();

for (const [id, picture] of [['rear-scene', scene('you')], ['face-scene', faceScene()]] as const) {
  const place = document.getElementById(id);
  if (place) place.innerHTML = picture;
}

// Without anything that was added to the address on the way here.
const [symbol] = createStructuredAppend(new URL('.', location.href).href, {level: 'M', maxVersion: 40});
const share = document.getElementById('share-code');
if (symbol && share) share.innerHTML = symbol.toSvg();
