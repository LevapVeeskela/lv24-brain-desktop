import { useEffect, type RefObject } from "react";

/**
 * Publishes, as a body CSS variable, the distance from the top edge of
 * `target` to the bottom of the viewport, so fixed toasts can sit above a
 * bottom action row however much it wraps. Updates on element resize and
 * window resize; removed on unmount. Without ResizeObserver nothing is set
 * and the stylesheet fallback applies.
 */
export function useBottomInset(
  target: RefObject<HTMLElement | null>,
  cssVar: `--${string}`,
): void {
  useEffect(() => {
    const element = target.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const style = document.body.style;
    const publish = (): void => {
      const inset = Math.max(0, window.innerHeight - element.getBoundingClientRect().top);
      style.setProperty(cssVar, `${Math.ceil(inset)}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    window.addEventListener("resize", publish);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", publish);
      style.removeProperty(cssVar);
    };
  }, [target, cssVar]);
}
