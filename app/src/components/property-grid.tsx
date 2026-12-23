import type { ReactNode } from "react";

export function PropertyGrid({ children }: { children: ReactNode }) {
  return <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">{children}</div>;
}

export function PropertyRow({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <>
      <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
        {icon}
        <span>{label}</span>
      </span>
      {children}
    </>
  );
}
