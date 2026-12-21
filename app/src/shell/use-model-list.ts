import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { withRecent, type ModelEntry } from "../../../core/models.ts";

const NONE: readonly string[] = [];

export function useModelList({
  open,
  version,
  listModels,
  recent = NONE,
}: {
  open: boolean;
  version: string;
  listModels: () => Promise<ModelEntry[]>;
  recent?: readonly string[];
}) {
  const [refresh, setRefresh] = useState(0);
  const harnessKey = `${open}:${version}:${refresh}`;
  const [models, setModels] = useState<{ key: string; list: ModelEntry[] } | null>(null);
  const fetched = models?.key === harnessKey ? models.list : null;
  const list = useMemo(() => (fetched ? withRecent(fetched, recent) : null), [fetched, recent]);
  const loading = useRef<string | null>(null);
  const listRef = useRef(listModels);
  useEffect(() => {
    listRef.current = listModels;
  });
  const load = useCallback(() => {
    if (loading.current === harnessKey) return;
    loading.current = harnessKey;
    void listRef
      .current()
      .then(
        (m) => {
          if (loading.current === harnessKey) setModels({ key: harnessKey, list: m });
        },
        () => {},
      )
      .finally(() => {
        if (loading.current === harnessKey) loading.current = null;
      });
  }, [harnessKey]);
  useEffect(() => {
    if (open && models !== null && models.key !== harnessKey) load();
  }, [open, harnessKey, models, load]);
  const forget = useCallback(() => setRefresh((n) => n + 1), []);
  return { list, load, forget };
}
