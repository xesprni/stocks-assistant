import {
  AppNavigationPopover,
  WorkspaceNavigation,
  type AppNavGroup
} from "@/components/shell/AppNavigation";
import { BrandMark } from "@/components/shell/BrandMark";
import { UserAvatarMenu } from "@/components/shell/UserAvatarMenu";
import { Button } from "@/components/ui/button";
import { Glass } from "glisse";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { AppLanguage } from "@/i18n";
import { getMessages, i18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type {
  AuthUser
} from "@/types/app";
import type { EffectiveTheme, Page, Theme } from "@/types/ui";
import {
  ChevronUp,
  MessageSquareText,
  Monitor,
  Moon,
  Sun
} from "lucide-react";
import type { RefObject } from "react";

export function Header({
  canChat = false,
  chatTriggerRef,
  isMobileVisible,
  language,
  navigationGroups,
  onHideMobileChrome,
  onHome,
  onLogout,
  onOpenChat,
  onUpdateProfile,
  page,
  refractWorkspace,
  setPage,
  onThemeChange,
  resolvedTheme,
  theme,
  user,
}: {
  canChat?: boolean;
  chatTriggerRef?: RefObject<HTMLButtonElement | null>;
  isMobileVisible: boolean;
  language: AppLanguage;
  navigationGroups: AppNavGroup[];
  onHideMobileChrome: () => void;
  onHome?: () => void;
  onLogout: () => void;
  onOpenChat?: () => void;
  onUpdateProfile: (payload: { display_name?: string; avatar_base64?: string }) => Promise<AuthUser>;
  page: Page | null;
  refractWorkspace: boolean;
  setPage: (page: Page) => void;
  onThemeChange: (theme: Theme) => void;
  resolvedTheme: EffectiveTheme;
  theme: Theme;
  user: AuthUser | null;
}) {
  const themeLabels = getMessages(language).shell.themeLabels;
  const themeIcons = { system: <Monitor />, dark: <Moon />, light: <Sun /> };
  const themeOptions: Theme[] = ["system", "dark", "light"];
  const hideMobileChromeLabel = getMessages(language).shell.hideMobileChromeLabel;
  const navigationLabel = getMessages(language).shell.navigationLabel;
  const closeNavigationLabel = getMessages(language).shell.closeNavigationLabel;
  const sectionPage = page === "company" ? "watchlist" : page;
  const currentItem = navigationGroups.flatMap((group) => group.items).find((item) => item.id === sectionPage);
  const primaryGroup = navigationGroups.find((group) => group.id === "primary");
  const primaryPage = primaryGroup?.items.some((item) => item.id === sectionPage);
  const nextTheme: Theme = theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
  const activeThemeIcon = themeIcons[theme];
  const nextThemeLabel = themeLabels[nextTheme];

  return (
    <header
      data-glisse-refraction={refractWorkspace ? undefined : "off"}
      className={cn(
        "app-header flex min-h-12 shrink-0 items-center justify-between gap-2 sm:min-h-[3.25rem] sm:gap-3",
        !isMobileVisible && "mobile-header-hidden",
      )}
    >
      <Glass aria-hidden="true" className="workspace-bar-glass" variant="regular" />
      <div className="flex min-w-0 items-center gap-2.5">
        <AppNavigationPopover
          closeLabel={closeNavigationLabel}
          currentPage={sectionPage}
          groups={navigationGroups}
          label={navigationLabel}
          language={language}
          onNavigate={setPage}
        />
        <button
          aria-label={i18n[language].shell.goToStartPage}
          className="workspace-brand apple-pressable"
          disabled={!onHome}
          onClick={onHome}
          type="button"
        >
          <BrandMark />
          <span className="hidden sm:block">Stocks Assistant</span>
        </button>
        <div className={cn("workspace-location min-w-0", primaryPage && "workspace-location-primary")} aria-live="polite">
          <p className="truncate text-sm font-semibold tracking-[-0.012em] text-foreground">{currentItem?.label}</p>
          <p className="hidden truncate text-[0.6875rem] leading-4 text-muted-foreground md:block">{currentItem?.hint}</p>
        </div>
      </div>
      {primaryGroup && <WorkspaceNavigation group={primaryGroup} page={sectionPage} onNavigate={setPage} />}
      <div className="flex shrink-0 items-center gap-1.5">
        {canChat && onOpenChat ? (
          <Button
            aria-label={getMessages(language).shell.mobileChatButton}
            className="hidden min-[1120px]:inline-flex xl:hidden"
            onClick={onOpenChat}
            ref={chatTriggerRef}
            size="sm"
            title={getMessages(language).shell.mobileChatButton}
            type="button"
            variant="secondary"
          >
            <MessageSquareText className="size-3.5" />
            <span>{getMessages(language).shell.mobileChatButton}</span>
          </Button>
        ) : null}
        <Button
          aria-label={hideMobileChromeLabel}
          className="size-9 rounded-full lg:hidden"
          onClick={onHideMobileChrome}
          size="icon"
          title={hideMobileChromeLabel}
          type="button"
          variant="outline"
        >
          <ChevronUp className="size-4" />
        </Button>
        <Button
          aria-label={`${themeLabels.switchTo} ${nextThemeLabel}`}
          className="size-9 rounded-full sm:hidden"
          onClick={() => onThemeChange(nextTheme)}
          size="icon"
          title={`${themeLabels.switchTo} ${nextThemeLabel}`}
          type="button"
          variant="outline"
        >
          {activeThemeIcon}
        </Button>
        <div className="hidden shrink-0 sm:flex">
          <SegmentedControl
            label={`${themeLabels.current}${themeLabels[theme]}`}
            className="theme-toggle"
            options={themeOptions.map((value) => {
              const label = themeLabels[value];
              const title = value === "system"
                ? `${label} (${resolvedTheme === "dark" ? themeLabels.darkNow : themeLabels.lightNow})`
                : label;
              return { value, label: "", icon: themeIcons[value], ariaLabel: `${themeLabels.switchTo} ${title}` };
            })}
            onValueChange={onThemeChange}
            value={theme}
          />
        </div>
        <UserAvatarMenu
          language={language}
          onLogout={onLogout}
          onUpdateProfile={onUpdateProfile}
          user={user}
        />
      </div>
    </header>
  );
}
