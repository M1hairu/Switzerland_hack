// Per-account wait alarm. The escape hatch watches the whole inbox (the oldest unconsumed post
// anywhere). This watches each poster alone, so one account left sitting past N blocks is named
// even while another poster's post is still fresh.

/**
 * @param {{ posts: { poster: string, height: number, consumed: boolean }[],
 *           nowHeight: number, maxWait: number }} s
 * @returns {{ poster: string, height: number, waited: number }[]}
 *   One row per poster whose oldest unconsumed post satisfies `nowHeight - height > maxWait`.
 *   maxWait 0 alarms on any unconsumed post from an earlier height. Rows follow that height,
 *   then the poster.
 */
export function waiting({ posts, nowHeight, maxWait }) {
  /** @type {Map<string, number>} poster → oldest height still waiting */
  const oldest = new Map();
  for (const post of posts) {
    if (post.consumed) continue;
    if (!(nowHeight - post.height > maxWait)) continue;
    const prev = oldest.get(post.poster);
    if (prev === undefined || post.height < prev) oldest.set(post.poster, post.height);
  }
  return [...oldest.entries()]
    .map(([poster, height]) => ({ poster, height, waited: nowHeight - height }))
    .sort((a, b) => a.height - b.height || (a.poster < b.poster ? -1 : a.poster > b.poster ? 1 : 0));
}
