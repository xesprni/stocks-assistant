import { getMessages, i18n, type AppLanguage } from "@/i18n";
import { followInternalLink, pathForPage } from "@/lib/routes";
import type { Page } from "@/types/ui";
import { Button as GlassButton, TabBar, type TabBarItem } from "glisse";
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
import { forwardRef, useMemo, type AnchorHTMLAttributes, type CSSProperties, type ReactNode, type RefObject } from "react";

interface QuickNavSpec {
  id: Page;
  label: string;
  icon: ReactNode;
}

const MAX_QUICK_TABS = 4;

/**
 * 移动端底部液态玻璃导航栏：左侧为可拖拽/弹性折射的快捷切换胶囊，右侧为独立 AI 对话玻璃球。
 */
export function MobileBottomNav({
  canChat,
  canPage,
  chatOpen,
  chatTriggerRef,
  language,
  onNavigate,
  onOpenChat,
  page,
  refractWorkspace,
}: {
  canChat: boolean;
  canPage: (target: Page) => boolean;
  chatOpen: boolean;
  chatTriggerRef?: RefObject<HTMLButtonElement | null>;
  language: AppLanguage;
  onNavigate: (page: Page) => void;
  onOpenChat: () => void;
  page: Page | null;
  refractWorkspace: boolean;
}) {
  const shell = getMessages(language).shell;
  const nav = i18n[language].nav;

  // 优先展示高频主能力（今日、公司、组合、财报），若角色裁剪了某项则顺延补齐其余主工作台入口。
  const quickTabs = useMemo<QuickNavSpec[]>(() => {
    const candidates: QuickNavSpec[] = [
      { id: "overview", label: shell.primary.today, icon: <Home strokeWidth={1.85} /> },
      { id: "watchlist", label: shell.primary.companies, icon: <Star strokeWidth={1.85} /> },
      { id: "portfolio", label: shell.primary.portfolio, icon: <BriefcaseBusiness strokeWidth={1.85} /> },
      { id: "earnings", label: shell.primary.earnings, icon: <Radar strokeWidth={1.85} /> },
      { id: "knowledge", label: shell.primary.knowledge, icon: <BookOpen strokeWidth={1.85} /> },
      { id: "scheduler", label: shell.primary.alerts, icon: <Clock strokeWidth={1.85} /> },
      { id: "quant", label: nav.quant[0], icon: <LineChart strokeWidth={1.85} /> },
    ];
    return candidates.filter((entry) => canPage(entry.id)).slice(0, MAX_QUICK_TABS);
  }, [canPage, nav.quant, shell.primary]);

  const tabItems = useMemo<TabBarItem[]>(
    () =>
      quickTabs.map((item) => ({
        value: item.id,
        label: item.label,
        icon: item.icon,
        href: pathForPage(item.id),
      })),
    [quickTabs],
  );

  const pageByHref = useMemo(
    () => new Map<string, Page>(quickTabs.map((item) => [pathForPage(item.id), item.id])),
    [quickTabs],
  );

  // 自定义链接组件拦截普通点击，支持在子路由（如 /dashboard/watchlist、/security/...）上再次点按同组 Tab 返回主视图。
  const BottomTabLink = useMemo(
    () =>
      forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement>>(function BottomTabLink(
        { href, onClick, ...props },
        ref,
      ) {
        return (
          <a
            {...props}
            href={href}
            onClick={(event) => {
              onClick?.(event);
              const target = href ? pageByHref.get(href) : undefined;
              if (target) followInternalLink(event, () => onNavigate(target));
            }}
            ref={ref}
          />
        );
      }),
    [onNavigate, pageByHref],
  );

  if (chatOpen || (tabItems.length === 0 && !canChat)) return null;

  const sectionPage: Page | null = page === "company" ? "watchlist" : page;
  const activeTabValue = sectionPage && tabItems.some((item) => item.value === sectionPage) ? sectionPage : null;
  const refraction = refractWorkspace ? undefined : "off";
  const chatLabel = shell.mobileChatButton;

  return (
    <div
      className="mobile-bottom-nav-shell"
      data-glisse-refraction={refraction}
    >
      <div className="mobile-bottom-nav-dock">
        {tabItems.length > 0 ? (
          <div
            className="mobile-bottom-nav-tabs-wrap"
            style={{ "--tab-count": tabItems.length } as CSSProperties}
          >
            <TabBar
              aria-label={shell.bottomNavigation}
              className="mobile-bottom-nav-tabs"
              data-glisse-refraction={refraction}
              items={tabItems}
              link={BottomTabLink}
              onValueChange={(next) => onNavigate(next as Page)}
              value={activeTabValue}
            />
          </div>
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
}
