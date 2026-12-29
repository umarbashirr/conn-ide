/** The cabin on the shore, with its stove lit. */
export const cabin = ({ x, size }) => (context, { width, height }, time) => {
  const s = size * Math.min(width, 900) * 0.62;
  context.translate(x * width, height * 0.925);
  const warm = 0.9 + 0.1 * Math.sin(time * 3.1) * Math.sin(time * 1.7);
  const glow = context.createRadialGradient(0, -s * 0.3, 0, 0, -s * 0.3, s * 2);
  glow.addColorStop(0, `rgb(255 176 92 / ${0.42 * warm})`);
  glow.addColorStop(1, 'rgb(255 176 92 / 0)');
  context.fillStyle = glow;
  context.fillRect(-s * 2, -s * 2.3, s * 4, s * 4);

  // A steep roof down to the snow, and one tall window.
  const shape = (...points) => { context.beginPath(); points.forEach(([px, py]) => context.lineTo(px * s, py * s)); context.fill(); };
  context.fillStyle = '#0a1122';
  shape([0.3, -0.62], [0.3, -1.12], [0.42, -1.12], [0.42, -0.4]);
  shape([-0.82, 0.06], [0, -1.36], [0.82, 0.06]);
  context.globalAlpha = warm;
  context.fillStyle = '#ffc373';
  shape([-0.42, -0.06], [0, -0.92], [0.42, -0.06]);
  context.fillStyle = '#0a1122';
  shape([-0.02, -0.06], [-0.02, -0.95], [0.02, -0.95], [0.02, -0.06]);
  shape([-0.4, -0.4], [-0.4, -0.44], [0.4, -0.44], [0.4, -0.4]);
};
