import { createContext, useContext, type ReactNode } from "react";
import type { IconName } from "../shared/icons";
import type { PlaceSource } from "./sidebar";

export interface ListSources {
  label: string;
  currentTitle?: string;
  items: readonly PlaceSource[];
  selected: string;
  onSelect: (id: string) => void;
  action?: { label: string; icon?: IconName; onRun: () => void };
}

const ListSourcesContext = createContext<ListSources | null>(null);

export function ListSourcesProvider({ sources, children }: { sources: ListSources | null; children: ReactNode }) {
  return <ListSourcesContext value={sources}>{children}</ListSourcesContext>;
}

export function useListSources(): ListSources | null {
  return useContext(ListSourcesContext);
}
