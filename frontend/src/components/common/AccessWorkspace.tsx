import * as Tabs from "@radix-ui/react-tabs";
import { Search, type LucideIcon } from "lucide-react";
import { useId, type ReactNode } from "react";

import { Input } from "@/components/ui/input";
import "./access-workspace.css";

export function AccessWorkspace({ title, actions, children }: {
  title: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  return <section className="access-workspace" aria-labelledby={titleId}>
    <div className="access-content">
      <header className="access-header">
        <h1 id={titleId}>{title}</h1>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </header>
      {children}
    </div>
  </section>;
}

export function AccessNavigation({ label, items }: {
  label: string;
  items: { value: string; label: string; icon: LucideIcon }[];
}) {
  return <Tabs.List className="access-navigation" aria-label={label}>
    {items.map(({ value, label: text, icon: Icon }) => <Tabs.Trigger key={value} value={value}>
      <Icon aria-hidden="true" />{text}
    </Tabs.Trigger>)}
  </Tabs.List>;
}

export function AccessSearch({ label, value, onChange }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return <div className="relative min-w-0 flex-1">
    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
    <Input type="search" className="w-full ps-9" aria-label={label} placeholder={label}
      value={value} onChange={(event) => onChange(event.target.value)} />
  </div>;
}
