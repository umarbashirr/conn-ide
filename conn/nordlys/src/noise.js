/** The same random numbers every time, so the mountains stay put. */
export function random(seed) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/** A smooth line that wanders between -1 and 1. */
export function wander(seed, detail = 5) {
  const next = random(seed);
  const waves = Array.from({ length: detail }, (_, i) => ({ step: 1.7 ** i * (1.5 + next()), at: next() * 9, tall: 0.62 ** i }));
  const most = waves.reduce((sum, wave) => sum + wave.tall, 0);
  return (x) => waves.reduce((sum, wave) => sum + Math.sin(x * wave.step + wave.at) * wave.tall, 0) / most;
}
