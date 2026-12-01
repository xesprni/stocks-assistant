import { BarChart3, BookOpen, BriefcaseBusiness, ScrollText } from "lucide-react";

export const companyTabs = [
  { id: "chart", icon: BarChart3, permission: "market:read" },
  { id: "financials", icon: ScrollText, permission: "fundamentals:read" },
  { id: "news", icon: BookOpen, permission: "market:read" },
  { id: "position", icon: BriefcaseBusiness, permission: "portfolio:read" },
] as const;
