import { createContext, useContext } from "react";

export interface ListToggleState {
  shown: boolean;
  toggle: () => void;
  shortcut: string;
}

export const ListToggleContext = createContext<ListToggleState | null>(null);

export const useListToggle = (): ListToggleState | null => useContext(ListToggleContext);
