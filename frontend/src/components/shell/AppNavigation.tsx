import type { ReactNode } from "react";
import { Check, Menu, X } from "lucide-react";
import { Button, Glass } from "glisse";
import { getMessages, type AppLanguage } from "@/i18n";
import { useHeaderPopover } from "@/hooks/useHeaderPopover";
import { followInternalLink } from "@/lib/routes";
import type { Page } from "@/types/ui";

export type AppNavItem = {
  hint: string;
  href: string;
  icon: ReactNode;
  id: Page;
  label: string;
};

export type AppNavGroup = {
  id: string;
  items: AppNavItem[];
  label: string;
};

export function WorkspaceNavigation({ group, page, onNavigate }: {
  group: AppNavGroup;
  page: Page | null;
  onNavigate: (page: Page) => void;
}) {
  return (
    <nav aria-label={group.label} className="workspace-navigation">
      {group.items.map((item) => (
        <a
          aria-current={item.id === page ? "page" : undefined}
          href={item.href}
          key={item.id}
          onClick={(event) => followInternalLink(event, () => onNavigate(item.id))}
        >
          {item.label}
        </a>
      ))}
    </nav>
  );
}

function NavigationItem({
  currentPage,
  item,
  onNavigate,
}: {
  currentPage: Page | null;
  item: AppNavItem;
  onNavigate: (page: Page) => void;
}) {
  const active = item.id === currentPage;
  return (
    <a
      aria-current={active ? "page" : undefined}
      className="app-navigation-item"
      href={item.href}
      onClick={(event) => followInternalLink(event, () => onNavigate(item.id))}
    >
      <span className="app-navigation-icon" aria-hidden="true">{item.icon}</span>
      <span>{item.label}</span>
      {active && <Check aria-hidden="true" className="app-navigation-check" />}
    </a>
  );
}

export function AppNavigationPopover({
  closeLabel,
  currentPage,
  groups,
  label,
  language,
  onNavigate,
}: {
  closeLabel: string;
  currentPage: Page | null;
  groups: AppNavGroup[];
  label: string;
  language: AppLanguage;
  onNavigate: (page: Page) => void;
}) {
  const { open, rootRef, close, triggerProps, panelProps } = useHeaderPopover<HTMLElement>();

  function navigate(page: Page) {
    close(page === currentPage);
    onNavigate(page);
  }

  return (
    <div className="relative" ref={rootRef}>
      <Button
        {...triggerProps}
        aria-label={open ? closeLabel : label}
        className="app-navigation-trigger"
        disabled={groups.length === 0}
        icon={<span aria-hidden="true" className="navigation-glyph"><Menu /><X /></span>}
        size="lg"
        title={open ? closeLabel : label}
        type="button"
      />
      <div className="app-navigation-flyout" data-glisse-refraction={open ? undefined : "off"} data-state={panelProps["data-state"]}>
        <Glass aria-hidden="true" className="app-navigation-material" variant="regular" />
        <nav {...panelProps} aria-label={getMessages(language).shell.mainNavigation} className="app-navigation-popover">
          <div className="app-navigation-groups">
            {groups.map((group) => (
              <section aria-labelledby={`popover-nav-group-${group.id}`} key={group.id}>
                <h2 className="app-navigation-group-label" id={`popover-nav-group-${group.id}`}>{group.label}</h2>
                <ul className="app-navigation-links">
                  {group.items.map((item) => (
                    <li key={item.id}><NavigationItem currentPage={currentPage} item={item} onNavigate={navigate} /></li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </nav>
      </div>
    </div>
  );
}
