import {describe, expect, it} from 'vitest';
import {follow, keepInside, largestSide, type Panel} from '../src/facing/place.js';

/** A laptop, two phones, a tall tablet, and a tiny panel. */
const panels: Panel[] = [
  {
    width: 1120,
    height: 480,
    buttons: {x: 140, y: 440},
    picture: {x: 846, y: 320}
  },
  {
    width: 358,
    height: 430,
    buttons: {x: 140, y: 390},
    picture: {x: 268, y: 280}
  },
  {
    width: 343,
    height: 288,
    buttons: {x: 140, y: 248},
    picture: {x: 282, y: 186}
  },
  {
    width: 788,
    height: 740,
    buttons: {x: 140, y: 700},
    picture: {x: 440, y: 480}
  },
  // Without the picture.
  {
    width: 788,
    height: 900,
    buttons: {x: 140, y: 860},
    picture: {x: 788, y: 900}
  },
  {
    width: 200,
    height: 160,
    buttons: {x: 60, y: 120},
    picture: {x: 150, y: 110}
  }
];

describe('where the code stands in its panel', () => {
  it('keeps all of it in the panel and out of both corners, wherever it is dragged and however large it is', () => {
    for (const panel of panels) {
      const most = largestSide(panel);
      expect(most).toBeGreaterThan(100);
      for (const share of [0.3, 0.5, 0.75, 1]) {
        for (let x = -1000; x <= 1000; x += 50) {
          for (let y = -1000; y <= 1000; y += 50) {
            const {side, ...place} = keepInside({x, y, side: most * share}, panel);
            expect(side).toBe(most * share);
            expect(place.x).toBeGreaterThanOrEqual(0);
            expect(place.y).toBeGreaterThanOrEqual(0);
            expect(place.x + side).toBeLessThanOrEqual(panel.width + 1e-6);
            expect(place.y + side).toBeLessThanOrEqual(panel.height + 1e-6);
            expect(place.x >= panel.buttons.x || place.y + side <= panel.buttons.y + 1e-6).toBe(
              true
            );
            expect(
              place.x + side <= panel.picture.x + 1e-6 || place.y + side <= panel.picture.y + 1e-6
            ).toBe(true);
          }
        }
      }
    }
  });

  it('leaves it alone where nothing is in the way', () => {
    expect(keepInside({x: 20, y: 30, side: 200}, panels[0]!)).toEqual({
      x: 20,
      y: 30,
      side: 200
    });
    expect(keepInside({x: 300, y: 280, side: 200}, panels[0]!)).toEqual({
      x: 300,
      y: 280,
      side: 200
    });
  });

  it('follows one finger without changing the size', () => {
    const moved = follow({x: 10, y: 10, side: 100}, [{x: 50, y: 50}], [{x: 80, y: 40}], {
      least: 30,
      most: 200
    });
    expect(moved).toEqual({x: 40, y: 0, side: 100});
  });

  it('grows and shrinks around the middle of two fingers, within its limits', () => {
    const start = {x: 100, y: 100, side: 100};
    const from = [
      {x: 140, y: 150},
      {x: 160, y: 150}
    ];
    const limits = {least: 60, most: 200};
    expect(
      follow(
        start,
        from,
        [
          {x: 135, y: 150},
          {x: 165, y: 150}
        ],
        limits
      )
    ).toEqual({x: 75, y: 75, side: 150});
    expect(
      follow(
        start,
        from,
        [
          {x: 50, y: 150},
          {x: 250, y: 150}
        ],
        limits
      )
    ).toEqual({x: 50, y: 50, side: 200});
    expect(
      follow(
        start,
        from,
        [
          {x: 149, y: 150},
          {x: 151, y: 150}
        ],
        limits
      )
    ).toEqual({x: 120, y: 120, side: 60});
  });
});
