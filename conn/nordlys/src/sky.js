import { random } from './noise.js';

export const sky = (...colors) => (context, { width, height }) => {
  const fill = context.createLinearGradient(0, 0, 0, height * 0.75);
  colors.forEach((color, i) => fill.addColorStop(i / (colors.length - 1), color));
  context.fillStyle = fill;
  context.fillRect(0, 0, width, height);
};

export const stars = (count) => {
  const next = random(77);
  const all = Array.from({ length: count }, () => ({ x: next(), y: next() ** 1.4 * 0.62, size: 0.4 + next() ** 6 * 1.5, at: next() * 6 }));
  return (context, { width, height }, time) => {
    context.fillStyle = '#fff';
    for (const star of all) {
      context.globalAlpha = (0.55 + 0.35 * Math.sin(time * 0.9 + star.at)) * (1 - star.y);
      context.beginPath();
      context.arc(star.x * width, star.y * height, star.size, 0, 7);
      context.fill();
    }
  };
};

export const moon = ({ x, y, size }) => (context, { width, height }) => {
  const [cx, cy, r] = [x * width, y * height, size * Math.min(width, height)];
  const glow = context.createRadialGradient(cx, cy, r * 0.8, cx, cy, r * 7);
  glow.addColorStop(0, 'rgb(214 230 255 / .34)');
  glow.addColorStop(1, 'rgb(214 230 255 / 0)');
  context.fillStyle = glow;
  context.fillRect(0, 0, width, height);
  context.fillStyle = '#f4f7ff';
  context.beginPath();
  context.arc(cx, cy, r, 0, 7);
  context.fill();
};
