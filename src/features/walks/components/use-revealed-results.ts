import { useEffect, useRef, type RefObject } from "react";

/** Brings a resumed route into view once; later edits must not move the sheet. */
export function useRevealedResults(resumed: boolean): RefObject<HTMLElement | null> {
  const results = useRef<HTMLElement>(null);
  const resumedOnOpen = useRef(resumed);
  useEffect(() => {
    if (!resumedOnOpen.current) return;
    let innerFrame = 0;
    const frame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => results.current?.scrollIntoView({ block: "start", behavior: "auto" }));
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(innerFrame); };
  }, []);
  return results;
}
