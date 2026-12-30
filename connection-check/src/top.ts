import {faceScene, scene} from './scene.js';

for (const [id, picture] of [['rear-scene', scene('you')], ['face-scene', faceScene()]] as const) {
  const place = document.getElementById(id);
  if (place) place.innerHTML = picture;
}
