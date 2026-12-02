// Which recorded ML-KEM fingerprint was current at a post height.
// The chain registry serves only the live key, so this list is the watchtower's own history.

/**
 * Last rotation whose interval has started by `height`.
 * @param {number} height
 * @param {{ fingerprint: string, fromHeight: number }[]} rotations sorted by fromHeight
 * @returns {{ fingerprint: string, fromHeight: number } | undefined}
 */
function rotationAt(height, rotations) {
  let chosen;
  for (const r of rotations) {
    if (r.fromHeight <= height && (chosen === undefined || r.fromHeight >= chosen.fromHeight)) chosen = r;
  }
  return chosen;
}

/**
 * Fingerprint current at `height`: the last rotation with `fromHeight <= height`.
 * @param {number} height
 * @param {{ fingerprint: string, fromHeight: number }[]} rotations
 * @returns {string | undefined}
 */
export function keyAt(height, rotations) {
  return rotationAt(height, rotations)?.fingerprint;
}

/**
 * `current` when the post is sealed to the key that was current at its height,
 * `stale` when that fingerprint is an older rotation, `unknown` when it matches nothing.
 * A post between two rotations, sealed to the key the earlier rotation already retired, is stale.
 * @param {{ fingerprint: string, height: number }} post
 * @param {{ fingerprint: string, fromHeight: number }[]} rotations
 * @returns {"current" | "stale" | "unknown"}
 */
export function status(post, rotations) {
  const chosen = rotationAt(post.height, rotations);
  if (chosen && post.fingerprint === chosen.fingerprint) return "current";
  if (chosen && rotations.some((r) => r.fingerprint === post.fingerprint && r.fromHeight < chosen.fromHeight)) {
    return "stale";
  }
  return "unknown";
}
