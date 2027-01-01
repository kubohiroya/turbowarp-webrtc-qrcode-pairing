/** A window or screen narrower than this is on a phone. */
export const PHONE_BELOW = 500;
/**
 * How wide a phone is, about 65 mm, in the pixels of a larger screen. A larger code would keep the
 * devices apart, too far for the small code on the phone to be read.
 */
export const PHONE_WIDTH = 333;

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The panel, with the size buttons in its lower left corner and the picture of the camera in the lower right one. */
export interface Panel {
  readonly width: number;
  readonly height: number;
  /** The upper right corner of the buttons, and the upper left corner of the picture. */
  readonly buttons: Point;
  readonly picture: Point;
}

/** The square that holds the code together with the white margin that belongs to it. */
export interface Square extends Point {
  readonly side: number;
}

const clamp = (value: number, least: number, most: number): number =>
  Math.min(Math.max(value, least), most);

/** The largest square that leaves both corners free when it stands at the top, in the middle. */
export function largestSide({width, height, buttons, picture}: Panel): number {
  const besideButtons = width - 2 * buttons.x;
  const besidePicture = 2 * picture.x - width;
  return Math.max(
    0,
    Math.min(width, height, Math.max(buttons.y, besideButtons), Math.max(picture.y, besidePicture))
  );
}

/** Moves a square to the nearest place where all of it is in the panel and both corners stay free. */
export function keepInside({x, y, side}: Square, {width, height, buttons, picture}: Panel): Square {
  const wanted = clamp(y, 0, Math.max(0, height - side));
  // At its own height, or just above one of the corners.
  const places = [wanted, buttons.y - side, picture.y - side]
    .filter((top) => top >= 0 && top <= wanted)
    .flatMap((top) => {
      const least = top + side > buttons.y ? buttons.x : 0;
      const most = (top + side > picture.y ? picture.x : width) - side;
      return least <= most ? [{x: clamp(x, least, most), y: top, side}] : [];
    })
    .sort((a, b) => Math.hypot(a.x - x, a.y - wanted) - Math.hypot(b.x - x, b.y - wanted));
  return places[0] ?? {x: Math.max(0, (width - side) / 2), y: 0, side};
}

/**
 * The square after one or two fingers moved. The point of the code between them stays between them.
 * Always counted from where the fingers were put down, so that nothing adds up when an edge stops the code.
 */
export function follow(
  start: Square,
  from: readonly Point[],
  to: readonly Point[],
  sides: {least: number; most: number}
): Square {
  const middle = (points: readonly Point[]): Point => ({
    x: points.reduce((sum, {x}) => sum + x, 0) / points.length,
    y: points.reduce((sum, {y}) => sum + y, 0) / points.length
  });
  const spread = ([a, b]: readonly Point[]): number =>
    a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  const before = spread(from);
  const side = before
    ? clamp((start.side * spread(to)) / before, sides.least, sides.most)
    : start.side;
  const zoom = start.side ? side / start.side : 1;
  const [was, is] = [middle(from), middle(to)];
  return {
    x: is.x - (was.x - start.x) * zoom,
    y: is.y - (was.y - start.y) * zoom,
    side
  };
}
