import { getMessages, i18n, type AppLanguage } from "@/i18n";
import type { Page } from "@/types/ui";
import { Button as GlassButton, SegmentedControl as GlisseSegments } from "glisse";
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
 * 移动端底部液态玻璃导航栏：直接复用与投资组合市场切换一致的 Glisse SegmentedControl 弹性滑块与抬升透镜，
 * 关闭高开销的背景 SVG 折射（SegmentedControl 默认 bendsBackdrop=false）并调高玻璃通透度。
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

  const items = useMemo(() => {
    if (!tabSignature) return [];
    const ids = tabSignature.split(",") as Page[];
    return ids.map((id) => {
      const label = quickNavLabel(id, language);
      return {
        value: id,
        label: (
          <span className="mobile-bottom-nav-option">
            <span aria-hidden="true" className="mobile-bottom-nav-icon">
              {quickNavIcon(id)}
            </span>
            <span className="mobile-bottom-nav-label">{label}</span>
          </span>
        ),
      };
    });
  }, [language, tabSignature]);

  if (chatOpen || (items.length === 0 && !canChat)) return null;

  const sectionPage: Page | null = page === "company" ? "watchlist" : page;
  const activeValue = sectionPage && items.some((item) => item.value === sectionPage) ? sectionPage : null;
  const refraction = refractWorkspace ? undefined : "off";
  const chatLabel = shell.mobileChatButton;

  return (
    <div
      className="mobile-bottom-nav-shell"
      data-glisse-refraction={refraction}
    >
      <div className="mobile-bottom-nav-dock">
        {items.length > 0 ? (
          <nav
            aria-label={shell.bottomNavigation}
            className="mobile-bottom-nav-segment"
            style={{ "--tab-count": items.length } as CSSProperties}
          >
            <GlisseSegments
              aria-label={shell.bottomNavigation}
              className="mobile-bottom-nav-tabs"
              data-glisse-refraction={refraction}
              items={items}
              onValueChange={(next) => onNavigate(next as Page)}
              value={activeValue}
            />
          </nav>
        ) : null}
        {canChat ? (
          <GlassButton
            aria-expanded={chatOpen}
            aria-label={chatLabel}
            className="mobile-bottom-nav-chat"
            data-glisse-refraction={refraction}
            icon={<MessageSquareText strokeWidth={1.9} />}
            onClick={onOpenChat}
            ref={chatTriggerRef}
            tint="hsl(var(--primary))"
            title={chatLabel}
            type="button"
          />
        ) : null}
      </div>
    </div>
  );
});
