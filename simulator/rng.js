// Seeded random numbers so every experiment run can be reproduced exactly.

export function createRng(seed = 42) {
  let a = seed >>> 0;
  const next = () => {
    // mulberry32
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  const normal = (mean = 0, sd = 1) => {
    if (spare !== null) { const v = spare; spare = null; return mean + sd * v; }
    let u = 0;
    while (u === 0) u = next();
    const v = next();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return mean + sd * r * Math.cos(2 * Math.PI * v);
  };
  const uniform = (lo, hi) => lo + (hi - lo) * next();
  // Save/restore the generator so a run can be paused and resumed in another process.
  const getState = () => ({ a, spare });
  const setState = (s) => { a = s.a >>> 0; spare = s.spare; };
  return { next, normal, uniform, getState, setState };
}
