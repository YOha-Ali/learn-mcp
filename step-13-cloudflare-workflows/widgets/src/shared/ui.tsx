import type { ReactNode } from "react";
import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps/react";

export const money = (n: number) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Keeps content out from under a phone's notch or the chat's composer.
export function Shell({ context, children }: { context?: McpUiHostContext; children: ReactNode }) {
  const inset = context?.safeAreaInsets;
  return (
    <main style={inset ? { padding: `${12 + inset.top}px ${12 + inset.right}px ${12 + inset.bottom}px ${12 + inset.left}px` } : undefined}>
      {children}
    </main>
  );
}

// A failure the person must hear about. role="alert" makes a screen reader say it.
export const ErrorNote = ({ children }: { children: ReactNode }) => (
  <p className="msg error" role="alert">
    {children}
  </p>
);
