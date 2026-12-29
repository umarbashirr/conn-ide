import { random, wander } from './noise.js';

const across = (width, step, draw) => { for (let x = -step; x <= width + step; x += step) draw(x); };

export const ridge = ({ height: up, color }) => {
  const [shape, rough] = [wander(up * 1000), wander(up * 3331, 9)];
  return (context, { width, height }) => {
    const top = (x) => { const t = x / Math.max(width, 700) * 4; return height * (1 - up) - height * 0.075 * (1 - Math.abs(shape(t)) * 2) - height * 0.02 * rough(t * 3); };
    const fill = context.createLinearGradient(0, height * (0.9 - up), 0, height);
    fill.addColorStop(0, color);
    fill.addColorStop(1, '#0a1630');
    context.fillStyle = fill;
    context.beginPath();
    context.moveTo(-9, height);
    across(width, 3, (x) => context.lineTo(x, top(x)));
    context.lineTo(width + 9, height);
    context.fill();
  };
};

/** Still water: what is above it, upside down and dimmer. */
export const lake = ({ height: up }) => (context, { width, height }, time) => {
  const shore = height * (1 - up);
  const scale = context.canvas.height / height;
  for (let y = 0; y < height - shore; y += 2) {
    const drift = Math.sin(y * 0.35 + time * 1.3) * y * 0.03;
    context.drawImage(context.canvas, 0, (shore - y * 2.1 - 2) * scale, context.canvas.width, 2 * scale, drift, shore + y, width, 2.5);
  }
  const shade = context.createLinearGradient(0, shore, 0, height);
  shade.addColorStop(0, 'rgb(8 17 38 / .12)');
  shade.addColorStop(1, 'rgb(6 11 26 / .72)');
  context.fillStyle = shade;
  context.fillRect(0, shore, width, height - shore);
};

export const pines = ({ height: up, count }) => {
  const next = random(41);
  const all = Array.from({ length: count }, () => ({ x: next(), tall: 0.05 + next() ** 2 * 0.13 }));
  const bank = wander(12);
  return (context, { width, height }) => {
    const ground = (x) => height * (1 - up * 0.62) + height * 0.022 * bank(x / 260) - height * 0.05 * (x / width - 0.5) ** 2;
    context.fillStyle = '#060d1d';
    for (const { x, tall } of all) {
      const [px, base, h] = [x * width, ground(x * width) + 4, tall * height];
      for (let part = 0; part < 5; part++) {
        const y = base - h * (part * 0.17);
        const half = h * 0.17 * (1 - part * 0.17);
        context.beginPath();
        context.moveTo(px - half, y);
        context.lineTo(px, y - h * 0.32);
        context.lineTo(px + half, y);
        context.fill();
      }
    }
    context.beginPath();
    context.moveTo(-9, height);
    across(width, 6, (x) => context.lineTo(x, ground(x)));
    context.lineTo(width + 9, height);
    context.fill();
  };
};
