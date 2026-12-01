import { createContext } from "react";
import type { ChartIndicatorPreferences } from "@/types/market";

export const ChartIndicatorContext = createContext<{
  preferences: ChartIndicatorPreferences;
  saving: boolean;
  save: ((preferences: ChartIndicatorPreferences) => Promise<void>) | null;
}>({ preferences: {}, saving: false, save: null });
