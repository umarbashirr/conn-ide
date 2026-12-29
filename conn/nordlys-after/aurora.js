import { wander } from './noise.js';

/** Curtains of light, drifting behind the mountains. */
export const aurora = ({ colors, height: tall }) => {
  const bands = colors.map((color, i) => ({
    color,
    path: wander(90 + i * 17, 4),
    light: wander(31 + i * 7, 6),
  }));

  return (context, { width, height }, time) => {
    context.globalCompositeOperation = 'screen';
    bands.forEach(({ color, path, light }, i) => {
      for (let x = 0; x < width; x += 3) {
        const t = x / Math.max(width, 700) * 3;
        const foot = height * (0.5 - i * 0.09 + 0.09 * path(t + time * 0.05));
        const top = foot - height * tall * (0.75 + 0.25 * light(t * 2));
        const glow = 0.5 + 0.5 * light(t * 4 - time * 0.16);
        const fill = context.createLinearGradient(0, foot, 0, top);
        fill.addColorStop(0, `${color}00`);
        fill.addColorStop(0.1, color);
        fill.addColorStop(0.45, `${color}55`);
        fill.addColorStop(1, `${color}00`);
        context.globalAlpha = 0.2 + 0.8 * glow ** 2;
        context.fillStyle = fill;
        context.fillRect(x, top, 3, foot - top);
      }
    });
  };
};
