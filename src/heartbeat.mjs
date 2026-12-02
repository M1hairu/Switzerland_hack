// Offline expectation over peer heartbeat heights. Compares numbers only.
// A missing lastHeight, or a gap strictly larger than everyBlocks, is an alarm.
// This module posts nothing to the chain.

/**
 * @param {{ peers: { id: string, lastHeight?: number|null }[], nowHeight: number, everyBlocks: number }} input
 * @returns {{ id: string, lastHeight: number|null, behind: number|null }[]}
 */
export function check({ peers, nowHeight, everyBlocks }) {
  const alarms = [];
  for (const peer of peers) {
    if (peer.lastHeight == null) {
      alarms.push({ id: peer.id, lastHeight: null, behind: null });
      continue;
    }
    const behind = nowHeight - peer.lastHeight;
    if (behind > everyBlocks) {
      alarms.push({ id: peer.id, lastHeight: peer.lastHeight, behind });
    }
  }
  return alarms;
}
