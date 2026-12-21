// A tiny shared flag: a speed test is saturating the line. The gate refuses to start a watched
// write (its connectivity check could fail on a saturated line and trigger a false Revert) while
// it is set, and the speed test refuses to start while a job or a rollback window is open.
// Created once in wiring and handed to both.

export type LineLoad = {
  // Marks a test as running; call the returned function when it ends.
  begin(): () => void;
  active(): boolean;
};

export function createLineLoad(): LineLoad {
  let n = 0;
  return {
    begin() {
      n++;
      let ended = false;
      return () => {
        if (!ended) n--;
        ended = true;
      };
    },
    active: () => n > 0,
  };
}
