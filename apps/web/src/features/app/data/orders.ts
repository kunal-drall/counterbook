/** Blocks after which a dispatched order that is neither on the book nor filled is taken as gone. */
const DISPATCH_GRACE_BLOCKS = 10;

/**
 * Where the hook's recorded order stands when it isn't among the CoreAgent's open orders. The hook keeps
 * its record until its next loop sees the hold released, so "not on the book" can mean "not there yet"
 * (just dispatched) or "already done" (filled, rejected, cancelled).
 */
export function liveOrderStatus(
  cloidHex: string,
  placedBlock: number,
  blockNumber: number | null,
  fills: readonly { cloid?: string | null }[] | undefined,
): "dispatched" | "filled" | "gone" {
  if (fills?.some((f) => f.cloid?.toLowerCase() === cloidHex)) return "filled";
  if (blockNumber != null && blockNumber - placedBlock > DISPATCH_GRACE_BLOCKS) return "gone";
  return "dispatched";
}
