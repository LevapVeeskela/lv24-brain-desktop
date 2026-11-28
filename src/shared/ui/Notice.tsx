import type { PropsWithChildren, ReactNode } from "react";

export function Notice({
  variant,
  children,
  action,
  testId,
}: PropsWithChildren<{
  variant: "info" | "warning" | "error";
  action?: ReactNode;
  /** Stable e2e locator; omitted from the DOM when absent. */
  testId?: string;
}>) {
  return (
    <div
      className={`notice ${variant}`}
      role={variant === "error" ? "alert" : "status"}
      data-testid={testId}
    >
      {children}
      {action}
    </div>
  );
}
