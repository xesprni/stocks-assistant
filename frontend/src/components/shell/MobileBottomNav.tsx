import { getMessages, i18n, type AppLanguage } from "@/i18n";
import { followInternalLink, pathForPage } from "@/lib/routes";
import type { Page } from "@/types/ui";
import {
  BookOpen,
  BriefcaseBusiness,
  Clock,
  Home,
  LineChart,
  MessageSquareText,
  Radar,
  Star,
} from "lucide-react";
import { memo, useMemo, type CSSProperties, type ReactNode, type RefObject } from "react";

export const QUICK_NAV_CANDIDATES: readonly Page[] = [
  "overview",
  "watchlist",
  "portfolio",
  "earnings",
  "knowledge",
  "scheduler",
  "quant",
];

export const MAX_QUICK_TABS = 4;

interface QuickNavSpec {
  id: Page;
  href: string;
  label: string;
  icon: ReactNode;
}

function quickNavIcon(id: Page): ReactNode {
  switch (id) {
    case "overview": return <Home strokeWidth={1.85} />;
    case "watchlist": return <Star strokeWidth={1.85} />;
    case "portfolio": return <BriefcaseBusiness strokeWidth={1.85} />;
    case "earnings": return <Radar strokeWidth={1.85} />;
    case "knowledge": return <BookOpen strokeWidth={1.85} />;
    case "scheduler": return <Clock strokeWidth={1.85} />;
    case "quant": return <LineChart strokeWidth={1.85} />;
    default: return <Home strokeWidth={1.85} />;
  }
}

function quickNavLabel(id: Page, language: AppLanguage): string {
  const primary = getMessages(language).shell.primary;
  const nav = i18n[language].nav;
  switch (id) {
    case "overview": return primary.today;
    case "watchlist": return primary.companies;
    case "portfolio": return primary.portfolio;
    case "earnings": return primary.earnings;
    case "knowledge": return primary.knowledge;
    case "scheduler": return primary.alerts;
    case "quant": return nav.quant[0];
    default: return nav[id as keyof typeof nav]?.[0] ?? id;
  }
}

/**
 * 移动端底部液态玻璃导航栏：纯 CSS 液态玻璃材质 + GPU 合成滑动指示器，
 * 避免 JS 弹簧循环、Canvas 位移贴图与 SVG 滤镜在移动端滚动/点击时引发掉帧。
 */
export const MobileBottomNav = memo(function MobileBottomNav({
  canChat,
  chatOpen,
  chatTriggerRef,
  language,
  onNavigate,
  onOpenChat,
  page,
  refractWorkspace,
  tabSignature,
}: {
  canChat: boolean;
  chatOpen: boolean;
  chatTriggerRef?: RefObject<HTMLButtonElement | null>;
  language: AppLanguage;
  onNavigate: (page: Page) => void;
  onOpenChat: () => void;
  page: Page | null;
  refractWorkspace: boolean;
  tabSignature: string;
}) {
  const shell = getMessages(language).shell;

  const quickTabs = useMemo<QuickNavSpec[]>(() => {
    if (!tabSignature) return [];
    const ids = tabSignature.split(",") as Page[];
    return ids.map((id) => ({
      id,
      href: pathForPage(id),
      label: quickNavLabel(id, language),
      icon: quickNavIcon(id),
    }));
  }, [language, tabSignature]);

  if (chatOpen || (quickTabs.length === 0 && !canChat)) return null;

  const sectionPage: Page | null = page === "company" ? "watchlist" : page;
  const activeIndex = sectionPage ? quickTabs.findIndex((item) => item.id === sectionPage) : -1;
  const refraction = refractWorkspace ? undefined : "off";
  const chatLabel = shell.mobileChatButton;

  return (
    <div
      className="mobile-bottom-nav-shell"
      data-glisse-refraction={refraction}
    >
      <div className="mobile-bottom-nav-dock">
        {quickTabs.length > 0 ? (
          <nav
            aria-label={shell.bottomNavigation}
            className="mobile-bottom-nav-tabs"
            data-glisse-refraction={refraction}
            data-has-active={activeIndex >= 0 ? "true" : "false"}
            style={{
              "--tab-count": quickTabs.length,
              "--active-index": Math.max(activeIndex, 0),
            } as CSSProperties}
          >
            <span aria-hidden="true" className="mobile-bottom-nav-indicator" />
            {quickTabs.map((item) => {
              const active = item.id === sectionPage;
              return (
                <a
                  aria-current={active ? "page" : undefined}
                  className="mobile-bottom-nav-tab"
                  data-active={active ? "true" : undefined}
                  draggable={false}
                  href={item.href}
                  key={item.id}
                  onClick={(event) => followInternalLink(event, () => onNavigate(item.id))}
                >
                  <span aria-hidden="true" className="mobile-bottom-nav-icon">
                    {item.icon}
                  </span>
                  <span className="mobile-bottom-nav-label">{item.label}</span>
                </a>
              );
            })}
          </nav>
        ) : null}
        {canChat ? (
          <button
            aria-expanded={chatOpen}
            aria-label={chatLabel}
            className="mobile-bottom-nav-chat"
            data-glisse-refraction={refraction}
            onClick={onOpenChat}
            ref={chatTriggerRef}
            title={chatLabel}
            type="button"
          >
            <MessageSquareText aria-hidden="true" strokeWidth={1.9} />
          </button>
        ) : null}
      </div>
    </div>
  );
});
