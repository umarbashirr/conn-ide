let { paint } = await import('./scene.js');

const canvas = document.querySelector('canvas');
const context = canvas.getContext('2d');
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

function draw(now = 0) {
  const size = { width: innerWidth, height: innerHeight };
  canvas.width = size.width * devicePixelRatio;
  canvas.height = size.height * devicePixelRatio;
  context.scale(devicePixelRatio, devicePixelRatio);
  paint(context, size, now / 1000);
  if (!still) setTimeout(() => requestAnimationFrame(draw), 55);
}
draw();
addEventListener('resize', () => { if (still) draw(); });

// While working on it: the new scene takes over from the old one, in place.
new EventSource('/changes').onmessage = async () => {
  ({ paint } = await import(`./scene.js?${Date.now()}`));
  if (still) draw();
};
