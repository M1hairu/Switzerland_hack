// Remaining submitter bond after repeated slashes. Pure bigint arithmetic; nothing is sent.

/**
 * Bond left after `times` slashes of `slashUqor`. Floors at zero: a slash that
 * overruns the bond leaves 0 and `covered: false`.
 * @param {object} p
 * @param {bigint} p.bondUqor
 * @param {bigint} p.slashUqor
 * @param {bigint} [p.times]
 * @returns {{ remaining: bigint, covered: boolean }}
 */
export function afterSlash({ bondUqor, slashUqor, times = 1n }) {
  for (const [name, value] of Object.entries({ bondUqor, slashUqor, times })) {
    if (typeof value !== "bigint") throw new TypeError(`${name} must be a bigint`);
    if (value < 0n) throw new RangeError(`${name} must not be negative`);
  }
  const taken = slashUqor * times;
  if (taken > bondUqor) return { remaining: 0n, covered: false };
  return { remaining: bondUqor - taken, covered: true };
}
