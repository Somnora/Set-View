// Heap-growth measurement for the zero-allocation checks (test/alloc).
import v8 from 'node:v8';
import vm from 'node:vm';

/** The GC: the global one under --expose-gc, else one enabled at runtime. */
const gc: () => void =
  (globalThis as { gc?: () => void }).gc ??
  (() => {
    v8.setFlagsFromString('--expose-gc');
    return vm.runInNewContext('gc') as () => void;
  })();

/** Heap growth allowed over a measured loop: well under one small object per call. */
export const HEAP_BUDGET = 64 * 1024;

/**
 * Bytes the V8 heap grew by over `iterations` calls of `fn`: after a warm-up
 * long enough for the JIT to optimize it, two full GCs before each trial, and
 * the least of `trials` runs (a GC or a late code install only ever adds). A
 * hot path that allocates even one small object per call grows the heap by
 * hundreds of KB over 10k calls; an allocation-free one stays near zero.
 */
export function heapDelta(fn: (i: number) => void, iterations = 10_000, trials = 7): number {
  for (let i = 0; i < 20_000; i++) fn(i);
  let best = Number.MAX_VALUE;
  for (let trial = 0; trial < trials; trial++) {
    gc();
    gc();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < iterations; i++) fn(i);
    best = Math.min(best, process.memoryUsage().heapUsed - before);
  }
  return best;
}
