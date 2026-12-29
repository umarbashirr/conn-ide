import { cabin } from './cabin.js';
import { moon, sky, stars } from './sky.js';
import { lake, pines, ridge } from './land.js';

/** Painted from the back to the front. */
export const night = [
  sky('#070b20', '#15305c', '#4a6f96'),
  stars(260),
  moon({ x: 0.8, y: 0.17, size: 0.034 }),

  ridge({ height: 0.44, color: '#2c4c73' }),
  ridge({ height: 0.37, color: '#1c3557' }),
  ridge({ height: 0.31, color: '#11233e' }),

  lake({ height: 0.27 }),
  pines({ height: 0.13, count: 34 }),
  cabin({ x: 0.72, size: 0.15 }),
];

/** Draws every layer, `time` in seconds. */
export function paint(context, size, time) {
  for (const layer of night) {
    context.save();
    layer(context, size, time);
    context.restore();
  }
}
