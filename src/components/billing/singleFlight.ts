/**
 * One request at a time. A button's "pending" state cannot hold the line by itself: two taps in the same frame both
 * read the state before the first tap's update has rendered, and both would send. The gate is a plain flag, flipped
 * synchronously.
 */
export interface Gate {
  /** True if the caller may go ahead (and now holds the gate); false while someone else does. */
  enter(): boolean;
  leave(): void;
}

export function createGate(): Gate {
  let held = false;
  return {
    enter: () => {
      if (held) return false;
      held = true;
      return true;
    },
    leave: () => {
      held = false;
    },
  };
}
