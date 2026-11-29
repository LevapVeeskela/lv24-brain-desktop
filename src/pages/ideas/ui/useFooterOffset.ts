import { useEffect, type RefObject } from "react";

/** Body CSS variable the feedback channel lifts by while a drawer is open. */
export const DRAWER_FOOTER_VAR = "--idea-drawer-footer-height";

/**
 * Publishes the measured height of `footer` as a body CSS variable, so a
 * toast clears the footer even when its actions wrap onto more rows. The
 * stylesheet falls back to the fixed minimum without ResizeObserver.
 */
export function useFooterOffset(footer: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = footer.current;
    if (!element || typeof ResizeObserver === "undefined") {
      return;
    }
    const style = document.body.style;
    const publish = (): void => {
      style.setProperty(DRAWER_FOOTER_VAR, `${Math.ceil(element.getBoundingClientRect().height)}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      style.removeProperty(DRAWER_FOOTER_VAR);
    };
  }, [footer]);
}
