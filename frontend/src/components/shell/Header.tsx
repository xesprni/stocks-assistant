import {
  AppNavigationPopover,
  WorkspaceNavigation,
  type AppNavGroup
} from "@/components/shell/AppNavigation";
import { BrandMark } from "@/components/shell/BrandMark";
import { UserAvatarMenu } from "@/components/shell/UserAvatarMenu";
import { Button } from "@/components/ui/button";
import type { AppLanguage } from "@/i18n";
import { getMessages, i18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type {
  AuthUser
} from "@/types/app";
import type { EffectiveTheme, Page, Theme } from "@/types/ui";
import {
  ChevronUp,
  Monitor,
  Moon,
  Sun
} from "lucide-react";
import type { ReactNode } from "react";

export function Header({
  isMobileVisible,
  language,
  navigationGroups,
  onHideMobileChrome,
  onHome,
  onLogout,
  onUpdateProfile,
  page,
  setPage,
  onThemeChange,
  resolvedTheme,
  theme,
  user,
}: {
  isMobileVisible: boolean;
  language: AppLanguage;
  navigationGroups: AppNavGroup[];
  onHideMobileChrome: () => void;
  onHome?: () => void;
  onLogout: () => void;
  onUpdateProfile: (payload: { display_name?: string; avatar_base64?: string }) => Promise<AuthUser>;
  page: Page | null;
  setPage: (page: Page) => void;
  onThemeChange: (theme: Theme) => void;
  resolvedTheme: EffectiveTheme;
  theme: Theme;
  user: AuthUser | null;
}) {
  const themeLabels = getMessages(language).shell.themeLabels;
  const themeOptions: Array<{ value: Theme; label: string; icon: ReactNode }> = [
    { value: "system", label: themeLabels.system, icon: <Monitor /> },
    { value: "dark", label: themeLabels.dark, icon: <Moon /> },
    { value: "light", label: themeLabels.light, icon: <Sun /> },
  ];
  const hideMobileChromeLabel = getMessages(language).shell.hideMobileChromeLabel;
  const navigationLabel = getMessages(language).shell.navigationLabel;
  const closeNavigationLabel = getMessages(language).shell.closeNavigationLabel;
  const sectionPage = page === "company" ? "watchlist" : page;
  const currentItem = navigationGroups.flatMap((group) => group.items).find((item) => item.id === sectionPage);
  const primaryGroup = navigationGroups.find((group) => group.id === "primary");
  const primaryPage = primaryGroup?.items.some((item) => item.id === sectionPage);
  const nextTheme: Theme = theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
  const activeThemeIcon = theme === "system" ? <Monitor /> : theme === "dark" ? <Moon /> : <Sun />;
  const nextThemeLabel = themeOptions.find((option) => option.value === nextTheme)?.label ?? nextTheme;

  return (
    <header
      className={cn(
        "panel app-header flex min-h-14 shrink-0 items-center justify-between gap-3 rounded-none border-x-0 border-t-0 px-2.5 py-2 shadow-none sm:px-4 lg:px-5",
        !isMobileVisible && "mobile-header-hidden",
      )}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <AppNavigationPopover
          closeLabel={closeNavigationLabel}
          currentPage={sectionPage}
          groups={navigationGroups}
          label={navigationLabel}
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
        <Button
          aria-label={hideMobileChromeLabel}
          className="rounded-full lg:hidden"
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
          className="rounded-full sm:hidden"
          onClick={() => onThemeChange(nextTheme)}
          size="icon"
          title={`${themeLabels.switchTo} ${nextThemeLabel}`}
          type="button"
          variant="outline"
        >
          {activeThemeIcon}
        </Button>
        <div
          aria-label={`${themeLabels.current}${theme === "system" ? `${themeLabels.system} (${resolvedTheme === "dark" ? themeLabels.darkNow : themeLabels.lightNow})` : theme === "dark" ? themeLabels.dark : themeLabels.light}`}
          className="theme-toggle hidden shrink-0 items-center rounded-full bg-[var(--segment-track)] p-0.5 sm:inline-flex"
          role="group"
        >
          {themeOptions.map((option) => {
            const active = theme === option.value;
            const title =
              option.value === "system"
                ? `${themeLabels.system} (${resolvedTheme === "dark" ? themeLabels.darkNow : themeLabels.lightNow})`
                : option.label;
            return (
              <button
                aria-label={`${themeLabels.switchTo} ${title}`}
                aria-pressed={active}
                className={cn(
                  "grid h-7 w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_svg]:size-3.5",
                  active && "bg-[var(--segment-fill)] text-[color:var(--segment-ink)]",
                )}
                key={option.value}
                onClick={() => onThemeChange(option.value)}
                title={title}
                type="button"
              >
                {option.icon}
              </button>
            );
          })}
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
