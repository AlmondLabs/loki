import { useEffect, useRef, useState } from "react";
import { modBase } from "../workspace/env";
import { needsReload, shouldAutoReload } from "./model";
import { drafts } from "../shared/drafts";
import { Button } from "../components";

export const currentBuild = (): string | null => window.__LOKI__?.build ?? null;

async function servedBuildNow(): Promise<string | null> {
  try {
    const r = await fetch(`${modBase()}/health`, { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) return null;
    const j = (await r.json()) as { build?: unknown };
    return typeof j.build === "string" ? j.build : null;
  } catch {
    return null;
  }
}

export function useHealthBuild(): string | null {
  const current = currentBuild();
  const [health, setHealth] = useState<string | null>(null);
  const hiddenAt = useRef<number | null>(null);

  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup
  useEffect(() => {
    hiddenAt.current = document.visibilityState === "hidden" ? Date.now() : null;
    let timer: number | null = null;
    const start = () => {
      if (timer !== null) return;
      timer = window.setInterval(() => void servedBuildNow().then((b) => b && setHealth(b)), 60_000);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        const hiddenMs = hiddenAt.current === null ? 0 : Date.now() - hiddenAt.current;
        hiddenAt.current = null;
        void servedBuildNow().then((b) => {
          if (!b) return;
          if (shouldAutoReload(hiddenMs, needsReload(b, current), drafts.keys().length > 0)) location.reload();
          else setHealth(b);
        });
        start();
      } else {
        hiddenAt.current = Date.now();
        stop();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState === "visible") start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
  }, [current]);

  return health;
}

export function UpdateBar({ servedBuild, health }: { servedBuild: string | null; health: string | null }) {
  const current = currentBuild();

  if (!needsReload(servedBuild, current) && !needsReload(health, current)) return null;
  return (
    <div
      className="flex-none border-t border-loki-border bg-loki-panel px-3 py-2 in-[.loki-phone-dock]:px-3 in-[.loki-phone-dock]:py-2"
      style={{
        paddingLeft: "calc(var(--phone-space-3) + var(--phone-safe-left))",
        paddingRight: "calc(var(--phone-space-3) + var(--phone-safe-right))",
        paddingBottom: "calc(var(--phone-space-2) + var(--phone-safe-bottom))",
      }}
    >
      <Button block size="touch" tone="positive" onClick={() => location.reload()}>
        loki updated · tap to reload
      </Button>
    </div>
  );
}
