/**
 * Engine extension point. This module is imported by BOTH the main thread
 * (equation editor autocomplete/help) and the simulation worker, so functions
 * registered here can be used in equations and are simulated correctly.
 *
 * Example (see docs/EXTENDING.md):
 *
 *   import { registerFunction } from '@sysdynlab/engine';
 *   registerFunction({
 *     name: 'CLAMP',
 *     signature: 'CLAMP(x, low, high)',
 *     category: 'math',
 *     description: { en: 'Limits x to [low, high].', ja: 'x を [low, high] の範囲に収めます。' },
 *     minArgs: 3,
 *     maxArgs: 3,
 *     impl: (x, lo, hi) => Math.min(hi, Math.max(lo, x)),
 *   });
 */
export {};
