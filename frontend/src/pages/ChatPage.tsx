import { ChatSources } from "@/components/chat/ChatSources";
import { ChatTraceList } from "@/components/chat/ChatTraceList";
import { CopyButton } from "@/components/chat/CopyButton";
import { formatRelativeDate } from "@/components/chat/history-format";
import type { ConfirmFn } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ChatHistoryState } from "@/hooks/useConversations";
import type { AppLanguage } from "@/i18n";
import { formatTemplate, getMessages, i18n } from "@/i18n";
import { hasPendingChatQueue, visibleChatInputs } from "@/lib/chat-inputs";
import { persistChatThinkingEnabled, readChatThinkingEnabled, resetChatThinkingEnabled } from "@/lib/chat-thinking";
import { cn } from "@/lib/utils";
import type { ChatInput, ChatInputMode, ChatMessage, Conversation } from "@/types/app";
import {
  ArrowUp,
  Bot,
  BrainCircuit,
  ChartNoAxesCombined,
  ChevronDown,
  BriefcaseBusiness,
  History,
  Loader2,
  Maximize2,
  MessageSquareText,
  Minimize2,
  PencilLine,
  Plus,
  Send,
  Sparkles,
  Square,
  Star,
  Trash2,
  X
} from "lucide-react";
import type { FormEvent, RefObject } from "react";
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";

const ChatMarkdown = lazy(() =>
  import("@/components/chat/ChatMarkdown").then((module) => ({ default: module.ChatMarkdown })),
);

export function ChatPage({
  chatScrollRef,
  confirmAction,
  endRef,
  handleSend,
  handleChatScroll,
  handleStopStreaming,
  embedded = false,
  expanded = false,
  isSending,
  canSteer,
  isInputBusy,
  inputError,
  inputRetryMode,
  handleCancelInput,
  handleResumeInputQueue,
  language,
  displayName,
  onToggleExpanded,
  onClose,
  messages,
  prompt,
  chatHistory,
  setPrompt,
}: {
  chatScrollRef: RefObject<HTMLDivElement | null>;
  confirmAction: ConfirmFn;
  endRef: RefObject<HTMLDivElement | null>;
  handleSend: (event?: { preventDefault: () => void }, value?: string, options?: { forceNewSession?: boolean; newSession?: boolean; thinkingEnabled?: boolean; inputMode?: ChatInputMode }) => void;
  handleChatScroll: () => void;
  handleStopStreaming: () => void;
  embedded?: boolean;
  expanded?: boolean;
  isSending: boolean;
  canSteer: boolean;
  isInputBusy: boolean;
  inputError?: string;
  inputRetryMode?: ChatInputMode;
  handleCancelInput: (input: ChatInput) => void;
  handleResumeInputQueue: () => void;
  language: AppLanguage;
  displayName?: string;
  onToggleExpanded?: () => void;
  onClose?: () => void;
  messages: ChatMessage[];
  prompt: string;
  chatHistory: ChatHistoryState;
  setPrompt: (value: string) => void;
}) {
  const {
    conversations,
    activeId,
    createConversation,
    switchConversation,
    deleteConversation,
    clearMessages,
    clearAllConversations,
    isCreatingConversation,
    isActiveConversationLoading,
  } = chatHistory;
  const chatCopy = i18n[language].chat;
  const common = i18n[language].common;
  const uiCopy = i18n[language].chatUi;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mobileComposerOpen, setMobileComposerOpen] = useState(false);
  const [thinkingEnabled, setThinkingEnabled] = useState(readChatThinkingEnabled);
  const [inputMode, setInputMode] = useState<ChatInputMode>("queue");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const historyMenuRef = useRef<HTMLDivElement | null>(null);
  const historyTriggerRef = useRef<HTMLButtonElement>(null);
  const openComposerLabel = getMessages(language).chat.openComposerLabel;
  const closeComposerLabel = getMessages(language).chat.closeComposerLabel;
  const expandLabel = expanded
    ? (getMessages(language).chat.collapseChat)
    : (getMessages(language).chat.expandChat);
  const composerCopy = getMessages(language).chat;
  const thinkingLabel = formatTemplate(composerCopy.thinkingLabel, {
    state: thinkingEnabled ? composerCopy.thinkingOn : composerCopy.thinkingOff,
  });
  const isHistoryLoading = chatHistory.isLoading;
  const inputs = visibleChatInputs(chatHistory.activeConversation?.inputs ?? []);
  const hasPendingQueue = hasPendingChatQueue(inputs);
  const inputQueuePaused = chatHistory.activeConversation?.inputQueuePaused === true;
  const effectiveInputMode = inputRetryMode ?? inputMode;
  const queueSubmission = isSending || hasPendingQueue || inputQueuePaused;
  const sendLabel = isInputBusy ? chatCopy.inputSubmitting
    : effectiveInputMode === "steer" ? chatCopy.inputSteer
      : queueSubmission ? chatCopy.inputQueue : common.send;
  const canSubmit = Boolean(prompt.trim()) && !isInputBusy && !isActiveConversationLoading
    && (!isSending || Boolean(activeId))
    && (effectiveInputMode !== "steer" || canSteer || inputRetryMode === "steer");
  const isNewConversation = !isHistoryLoading && !isActiveConversationLoading && messages.length === 0 && !isSending;
  const greeting = displayName
    ? formatTemplate(uiCopy.greeting, { name: displayName })
    : uiCopy.greetingAnonymous;
  const explorePrompts = [
    { icon: <Star className="size-4" />, label: uiCopy.watchlistPrompt, prompt: uiCopy.watchlistPrompt },
    { icon: <ChartNoAxesCombined className="size-4" />, label: uiCopy.indicesPrompt, prompt: uiCopy.indicesPrompt },
    {
      icon: <BriefcaseBusiness className="size-4" />,
      label: uiCopy.explorePortfolio,
      prompt: getMessages(language).chat.analyzePortfolio,
    },
  ];
  const grouped = useMemo(() => {
    const groups: Record<string, Conversation[]> = {};
    for (const c of conversations) {
      const label = formatRelativeDate(c.updatedAt, language);
      (groups[label] ??= []).push(c);
    }
    return groups;
  }, [conversations, language]);

  useEffect(() => {
    if (!historyOpen) return;
    function closeFloatingPanels(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (historyMenuRef.current && !historyMenuRef.current.contains(target)) {
        setHistoryOpen(false);
      }
    }

    document.addEventListener("pointerdown", closeFloatingPanels);
    return () => document.removeEventListener("pointerdown", closeFloatingPanels);
  }, [historyOpen]);

  useEffect(() => {
    if (prompt.trim()) {
      setMobileComposerOpen(true);
    }
  }, [prompt]);

  useLayoutEffect(() => {
    // 抽屉重新挂载时先定位当前会话末尾，后续流式滚动仍由外层控制器管理。
    const element = chatScrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [chatScrollRef]);

  useEffect(() => {
    persistChatThinkingEnabled(thinkingEnabled);
  }, [thinkingEnabled]);

  useEffect(() => {
    setInputMode("queue");
  }, [activeId, isSending]);

  function resetThinkingMode() {
    resetChatThinkingEnabled();
    setThinkingEnabled(false);
  }

  function handleNew() {
    resetThinkingMode();
    if (isSending || isCreatingConversation || isNewConversation) return;
    void createConversation().catch(() => {
      // 新建失败时保留当前会话。
    });
  }

  async function handleClearAllHistory() {
    const confirmed = await confirmAction({
      cancelText: common.cancel,
      confirmText: common.clear,
      description: uiCopy.clearAllHistoryConfirmDescription,
      destructive: true,
      title: uiCopy.clearAllHistory,
    });
    if (!confirmed) return;
    clearAllConversations();
    setHistoryOpen(false);
  }

  function closeMobileComposer() {
    setMobileComposerOpen(false);
    if (window.matchMedia("(max-width: 1279px)").matches) {
      composerRef.current?.blur();
      requestAnimationFrame(() => composerTriggerRef.current?.focus({ preventScroll: true }));
    }
  }

  function openMobileComposer() {
    // 同一点击内显示并聚焦，保留移动浏览器唤起软键盘所需的用户手势。
    flushSync(() => setMobileComposerOpen(true));
    composerRef.current?.focus({ preventScroll: true });
  }

  function toggleThinkingEnabled() {
    // 持久化交由 useEffect([thinkingEnabled]) 统一执行，避免状态 updater 产生副作用。
    setThinkingEnabled((current) => !current);
  }

  function handleClearCurrent() {
    if (!activeId) return;
    resetThinkingMode();
    clearMessages(activeId);
  }

  function handleSwitchConversation(conversation: Conversation) {
    const isEmptyConversation = conversation.messageCount === 0 || (conversation.messages.length === 0 && !conversation.lastMessage);
    if (isEmptyConversation) {
      resetThinkingMode();
    }
    switchConversation(conversation.id);
    setHistoryOpen(false);
  }

  function handleComposerSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) return;
    handleSend(event, undefined, { thinkingEnabled, inputMode: effectiveInputMode });
    if (!queueSubmission && !inputRetryMode) {
      closeMobileComposer();
    }
  }

  function handleToggleFullscreen() {
    if (embedded && onToggleExpanded) {
      onToggleExpanded();
      return;
    }
    const root = document.documentElement;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {
        // Ignore browsers that block programmatic fullscreen exit.
      });
      return;
    }
    root.requestFullscreen?.().catch(() => {
      // Fullscreen is a convenience action and can be blocked by the browser.
    });
  }

  function sendPrompt(value: string) {
    const text = value.trim();
    if (!text || isSending) return;
    handleSend(undefined, text, { thinkingEnabled });
    closeMobileComposer();
  }

  function renderComposer() {
    const largeComposer = isNewConversation && !embedded;

    return (
      <form
        className="chat-composer shrink-0 bg-transparent px-2.5 pb-2.5 pt-1.5 sm:px-4 sm:pb-4"
        data-mobile-open={mobileComposerOpen}
        id="chat-composer"
        onSubmit={handleComposerSubmit}
      >
        <div
          className={cn(
            "chat-composer-surface flex w-full flex-col rounded-2xl border border-border/75 bg-card/90 px-3.5 py-2.5 shadow-[0_8px_30px_hsl(var(--foreground)/0.05),inset_0_1px_0_hsl(0_0%_100%/0.25)] backdrop-blur-xl transition-all duration-200 focus-within:border-primary/50 focus-within:bg-card focus-within:shadow-[0_12px_36px_hsl(var(--primary)/0.12),0_0_0_3px_hsl(var(--primary)/0.12)] sm:px-4 sm:py-3",
            !embedded && "mx-auto max-w-4xl",
            largeComposer ? "min-h-[132px]" : "min-h-[52px] sm:min-h-[58px]",
          )}
        >
          <div className="chat-composer-input flex min-h-0 flex-1 items-start gap-2">
            <Textarea
              aria-label={openComposerLabel}
              ref={composerRef}
              rows={2}
              className={cn(
                "max-h-[180px] min-w-0 flex-1 resize-none border-0 bg-transparent px-0 py-1 text-[16px] leading-6 shadow-none placeholder:text-muted-foreground/65 focus-visible:border-transparent focus-visible:bg-transparent focus-visible:ring-0",
                largeComposer ? "min-h-[68px]" : "min-h-8 text-[14px] leading-6 sm:min-h-9",
                embedded && "text-[14px] leading-6",
              )}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && window.matchMedia("(max-width: 1279px)").matches) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeMobileComposer();
                  return;
                }
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  if (!canSubmit) return;
                  handleSend(event, undefined, { thinkingEnabled, inputMode: effectiveInputMode });
                  if (!queueSubmission && !inputRetryMode) {
                    closeMobileComposer();
                  }
                }
              }}
              placeholder={uiCopy.promptPlaceholder}
              value={prompt}
            />
            <Button
              aria-label={closeComposerLabel}
              className="chat-composer-collapse shrink-0 rounded-full xl:hidden"
              onClick={closeMobileComposer}
              size="icon"
              title={closeComposerLabel}
              type="button"
              variant="ghost"
            >
              <ChevronDown className="size-4" />
            </Button>
          </div>
          <div className="chat-composer-actions mt-2 flex items-center justify-between gap-2 sm:mt-2.5 sm:gap-3">
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                aria-label={common.newChat}
                aria-busy={isCreatingConversation}
                className="size-8 shrink-0 rounded-full text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                disabled={isSending || isCreatingConversation || isNewConversation}
                onClick={handleNew}
                size="icon"
                title={common.newChat}
                type="button"
                variant="ghost"
              >
                {isCreatingConversation ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              </Button>
              <button
                aria-label={thinkingLabel}
                aria-pressed={thinkingEnabled}
                className={cn(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  thinkingEnabled
                    ? "border-primary/35 bg-primary/15 text-primary shadow-sm hover:bg-primary/20"
                    : "border-transparent bg-muted/50 text-muted-foreground hover:bg-muted/80 hover:text-foreground",
                )}
                onClick={toggleThinkingEnabled}
                title={thinkingLabel}
                type="button"
              >
                <BrainCircuit aria-hidden="true" className="size-3.5" />
                <span className="hidden sm:inline">{chatCopy.thinkingShort}</span>
              </button>
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              {isSending ? (
                <Button aria-label={chatCopy.stop} className="size-8 shrink-0 rounded-full" onClick={handleStopStreaming} size="icon" title={chatCopy.stop} type="button" variant="destructive">
                  <Square className="size-3 fill-current" />
                </Button>
              ) : null}
              <Button
                aria-label={sendLabel}
                className="h-8 shrink-0 gap-1.5 rounded-full px-3.5 text-xs font-medium shadow-sm transition-transform active:scale-[0.98]"
                disabled={!canSubmit}
                size="sm"
                title={sendLabel}
                type="submit"
              >
                {isInputBusy ? <Loader2 className="size-3.5 animate-spin" /> : <ArrowUp className="size-3.5" />}
                <span>{sendLabel}</span>
              </Button>
            </div>
          </div>
          {isSending || inputRetryMode ? (
            <div className="chat-composer-mode mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/45 pt-2">
              <select
                aria-label={chatCopy.inputMode}
                className="h-7 max-w-full rounded-full border border-border/75 bg-background/80 px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
                disabled={isInputBusy || Boolean(inputRetryMode)}
                onChange={(event) => setInputMode(event.target.value as ChatInputMode)}
                value={effectiveInputMode}
              >
                <option value="queue">{chatCopy.inputQueue}</option>
                <option disabled={!canSteer && inputRetryMode !== "steer"} value="steer">{chatCopy.inputSteer}</option>
              </select>
              <p className="text-[11px] text-muted-foreground">
                {effectiveInputMode === "steer" ? chatCopy.inputSteerHint : !canSteer && isSending ? chatCopy.inputAwaitingRun : chatCopy.inputQueueHint}
              </p>
            </div>
          ) : null}
          {inputError ? (
            <p className="mt-2 text-xs text-destructive" role="alert">{inputError} {inputRetryMode ? chatCopy.inputRetryHint : ""}</p>
          ) : null}
        </div>
      </form>
    );
  }

  return (
    <div className={cn("chat-page flex h-full min-h-0 flex-1 overflow-hidden", embedded && "min-h-0 rounded-none")}>
      <section className="finance-flat-page flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-transparent">
        <div className={cn("chat-header shrink-0 border-b border-border/50 px-3 py-2.5 sm:px-5", embedded && "py-2")}>
          <div className={cn("flex items-center justify-between gap-2", !embedded && "mx-auto max-w-4xl")}>
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="relative grid size-7 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-primary/20 via-primary/10 to-transparent text-primary ring-1 ring-primary/20">
                <Sparkles aria-hidden="true" className="size-3.5" />
                {isSending ? (
                  <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background animate-pulse" />
                ) : null}
              </span>
              <h1 className={cn("truncate font-semibold tracking-tight", embedded ? "text-[15px]" : "text-lg sm:text-xl")}>{uiCopy.title}</h1>
            </div>
            <div className="chat-header-actions flex shrink-0 items-center gap-1">
              <Button
                aria-label={common.newChat}
                aria-busy={isCreatingConversation}
                className="rounded-lg text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                disabled={isSending || isCreatingConversation || isNewConversation}
                onClick={handleNew}
                size="icon"
                title={common.newChat}
                type="button"
                variant="ghost"
              >
                {isCreatingConversation ? <Loader2 className="animate-spin" /> : <PencilLine />}
              </Button>
              <div className="relative" ref={historyMenuRef} onKeyDown={(event) => {
                if (!historyOpen || event.key !== "Escape" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                setHistoryOpen(false);
                historyTriggerRef.current?.focus({ preventScroll: true });
              }}>
                <Button
                  aria-expanded={historyOpen}
                  aria-haspopup="menu"
                  aria-label={common.history}
                  className={cn(
                    "rounded-lg text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                    historyOpen && "bg-muted/75 text-foreground",
                  )}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setHistoryOpen((current) => !current);
                  }}
                  ref={historyTriggerRef}
                  size="icon"
                  title={common.history}
                  type="button"
                  variant="ghost"
                >
                  <History />
                </Button>
                {historyOpen ? (
                  <div
                    className={cn(
                      "chat-history-menu absolute right-0 top-[calc(100%+0.5rem)] z-40 max-h-[min(520px,72dvh)] w-[calc(100vw-1.5rem)] max-w-[22rem] overflow-hidden rounded-2xl border border-border/80 bg-popover/95 p-2.5 shadow-2xl backdrop-blur-xl lg:max-h-none lg:w-[320px] lg:max-w-[calc(100vw-2rem)]",
                    )}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2 border-b border-border/45 px-1.5 pb-2">
                      <div>
                        <p className="text-xs font-semibold tracking-tight">{common.history}</p>
                        <p className="text-[10px] text-muted-foreground">{formatTemplate(uiCopy.sessions, { count: conversations.length })}</p>
                      </div>
                      {conversations.length > 0 ? (
                        <Button
                          aria-label={uiCopy.clearAllHistory}
                          className="shrink-0 rounded-lg"
                          onClick={handleClearAllHistory}
                          size="xs"
                          type="button"
                          variant="outline"
                        >
                          <Trash2 />
                          {uiCopy.clearAllHistory}
                        </Button>
                      ) : null}
                    </div>
                    {activeId ? (
                      <Button
                        className="mb-2 w-full justify-start rounded-lg text-muted-foreground hover:text-foreground"
                        onClick={handleClearCurrent}
                        size="xs"
                        type="button"
                        variant="ghost"
                      >
                        <Trash2 />
                        {uiCopy.clearCurrent}
                      </Button>
                    ) : null}
                    <div className="max-h-[min(410px,58dvh)] overflow-y-auto lg:max-h-[360px]">
                      {Object.entries(grouped).map(([label, convs]) => (
                        <div key={label} className="mb-2 last:mb-0">
                          <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/75">{label}</p>
                          <div className="space-y-0.5">
                            {convs.map((c) => (
                              <div
                                key={c.id}
                                className={cn(
                                  "group flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                  activeId === c.id ? "bg-primary/15 font-medium text-primary" : "text-muted-foreground hover:bg-muted/70 hover:text-foreground",
                                )}
                                onClick={() => {
                                  handleSwitchConversation(c);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key !== "Enter" && event.key !== " ") return;
                                  event.preventDefault();
                                  handleSwitchConversation(c);
                                }}
                                role="button"
                                tabIndex={0}
                              >
                                <MessageSquareText className="size-3.5 shrink-0 opacity-75" />
                                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                                <button
                                  aria-label={uiCopy.deleteConversation}
                                  className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground opacity-100 transition-opacity hover:bg-destructive/10 hover:text-destructive lg:size-5 lg:opacity-0 lg:group-hover:opacity-100"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    deleteConversation(c.id);
                                  }}
                                  title={uiCopy.deleteConversation}
                                  type="button"
                                >
                                  <X className="size-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                      {conversations.length === 0 ? (
                        <div className="px-2 py-8 text-center text-xs text-muted-foreground">{uiCopy.emptyHistory}</div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
              <Button
                aria-label={embedded ? expandLabel : uiCopy.fullscreen}
                className="rounded-lg text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                onClick={handleToggleFullscreen}
                size="icon"
                title={embedded ? expandLabel : uiCopy.fullscreen}
                type="button"
                variant="ghost"
              >
                {embedded && expanded ? <Minimize2 /> : <Maximize2 />}
              </Button>
              {onClose ? (
                <Button aria-label={getMessages(language).shell.closeMobileChatLabel} className="shrink-0 rounded-lg" onClick={onClose} size="icon" title={getMessages(language).shell.closeMobileChatLabel} type="button" variant="ghost">
                  <X />
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <div
          className="chat-messages min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 pt-4 sm:px-5 sm:pt-6"
          onScroll={handleChatScroll}
          ref={chatScrollRef}
        >
          <div className={cn("w-full space-y-5", !embedded && "mx-auto max-w-4xl")}>
            {isActiveConversationLoading ? (
              <div className="flex min-h-56 items-center justify-center">
                <div className="flex items-center gap-2 rounded-full border border-border/70 bg-card/80 px-4 py-2 text-sm text-muted-foreground shadow-sm backdrop-blur-md">
                  <Loader2 className="size-4 animate-spin text-primary" />
                  {common.loading}
                </div>
              </div>
            ) : null}
            {isNewConversation ? (
              <div className={cn("chat-welcome", !embedded && "chat-welcome-standalone")}>
                <div className="chat-welcome-badge" aria-hidden="true">
                  <Sparkles className="size-5" />
                </div>
                <h2>{greeting}</h2>
                <p className="chat-welcome-subtitle">{uiCopy.exploreTitle}</p>
                <div aria-label={uiCopy.quickInput} className={cn("chat-suggestions", !embedded && "chat-suggestions-grid")} role="group">
                  {explorePrompts.map((item) => (
                    <button key={item.label} onClick={() => sendPrompt(item.prompt)} type="button">
                      <span className="suggestion-icon" aria-hidden="true">{item.icon}</span>
                      <span className="suggestion-label">{item.label}</span>
                      <Send aria-hidden="true" className="suggestion-send" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {chatHistory.activeConversation?.nextBeforeSeq != null && (
              <button
                className="mx-auto block rounded-full border border-border/70 bg-background/70 px-3.5 py-1 text-xs font-medium text-primary transition-colors hover:border-primary/40 hover:bg-primary/5"
                disabled={chatHistory.loadingEarlier}
                onClick={() => void chatHistory.loadEarlier()}
              >
                {chatHistory.earlierError ? uiCopy.retryEarlier : uiCopy.loadEarlier}
              </button>
            )}
            {!isActiveConversationLoading && messages.map((message) => (
              <MessageRow key={message.id} message={message} language={language} embedded={embedded} />
            ))}
          </div>

          {inputs.length > 0 ? (
            <div className={cn("mt-4 shrink-0 rounded-2xl border border-border/55 bg-card/75 px-3 py-2.5 backdrop-blur-sm", !embedded && "mx-auto max-w-4xl")}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">{chatCopy.inputList} · {inputs.length}</p>
                {!isSending && hasPendingQueue ? (
                  <Button className="rounded-full" disabled={isInputBusy || isActiveConversationLoading} onClick={handleResumeInputQueue} size="xs" type="button" variant="outline">
                    {isInputBusy ? <Loader2 className="animate-spin" /> : null}{chatCopy.inputResume}
                  </Button>
                ) : null}
              </div>
              {inputQueuePaused && hasPendingQueue ? <p className="mb-1.5 text-[11px] text-muted-foreground">{chatCopy.inputPaused}</p> : null}
              <ul aria-label={chatCopy.inputList} aria-live="polite" className="max-h-36 space-y-1.5 overflow-y-auto">
                {inputs.map((input) => (
                  <li className="flex items-start gap-2 rounded-xl border border-border/45 bg-muted/35 px-3 py-2 text-xs" key={input.id}>
                    <div className="min-w-0 flex-1">
                      <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                        <span className="rounded-full bg-background/80 px-1.5 py-0.5 font-medium">{input.mode === "steer" ? chatCopy.inputSteer : chatCopy.inputQueue}</span>
                        <span className={cn(input.status === "failed" && "text-destructive")}>
                          {input.status === "pending" ? input.mode === "steer" ? chatCopy.inputPendingSteer : chatCopy.inputPendingQueue
                            : input.status === "running" ? chatCopy.inputRunning : input.status === "applied" ? chatCopy.inputApplied : chatCopy.inputFailed}
                        </span>
                      </div>
                      <p className="line-clamp-2 whitespace-pre-wrap break-words" title={input.message}>{input.message}</p>
                      {input.error ? <p className="mt-0.5 line-clamp-2 break-words text-[11px] text-destructive" title={input.error}>{input.error}</p> : null}
                    </div>
                    {input.status === "pending" || input.status === "failed" ? (
                      <Button aria-label={chatCopy.inputRemove} className="shrink-0 rounded-full" disabled={isInputBusy} onClick={() => handleCancelInput(input)} size="icon-sm" title={chatCopy.inputRemove} type="button" variant="ghost"><X /></Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div ref={endRef} />
        </div>
        {renderComposer()}
        <div className={cn("chat-composer-launcher shrink-0 px-3 pb-2 pt-1 xl:hidden", mobileComposerOpen && "hidden")}>
          <div className="flex items-center gap-2">
          <button
            aria-controls="chat-composer"
            aria-expanded={mobileComposerOpen}
            aria-label={openComposerLabel}
            className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-border/75 bg-card/90 px-3.5 text-left text-sm text-muted-foreground shadow-sm backdrop-blur-md transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openMobileComposer}
            ref={composerTriggerRef}
            type="button"
          >
            {isSending ? <Loader2 className="size-4 shrink-0 animate-spin text-primary" /> : <MessageSquareText className="size-4 shrink-0 text-primary/75" />}
            <span className="min-w-0 flex-1 truncate">{prompt.trim() || uiCopy.promptPlaceholder}</span>
            {prompt.trim() ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{composerCopy.draft}</span> : null}
          </button>
          {isSending ? (
            <Button className="h-10 shrink-0 rounded-full px-3.5" onClick={handleStopStreaming} size="sm" type="button" variant="destructive"><Square className="size-3 fill-current" />{chatCopy.stop}</Button>
          ) : null}
          </div>
          {inputError ? <p className="mt-1 text-xs text-destructive" role="alert">{inputError}</p> : null}
        </div>
      </section>
    </div>
  );
}

const MessageRow = memo(function MessageRow({ message, language, embedded }: {
  message: ChatMessage;
  language: AppLanguage;
  embedded?: boolean;
}) {
  const assistant = message.role === "assistant";
  const showStatus = assistant && message.pending && message.status;
  const hasTrace = Boolean(message.trace?.length);
  return (
    <div className={cn("group flex min-w-0 gap-2.5 sm:gap-3", assistant ? "justify-start" : "justify-end")}>
      {assistant ? (
        <div
          className={cn(
            "mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border border-primary/20 bg-gradient-to-br from-primary/15 via-primary/10 to-transparent text-primary shadow-sm",
            message.pending && "ring-2 ring-primary/20",
          )}
        >
          {message.pending ? <Loader2 className="size-3.5 animate-spin" /> : <Bot className="size-3.5" />}
        </div>
      ) : null}
      <div className={cn(
        "message-bubble min-w-0 max-w-[92%] border transition-shadow sm:max-w-[85%] xl:max-w-[82%]",
        embedded && "sm:max-w-[92%] xl:max-w-[90%]",
        assistant
          ? "chat-bubble-assistant rounded-2xl rounded-tl-md px-4 py-3 sm:px-5 sm:py-3.5"
          : "chat-bubble-user rounded-2xl rounded-br-md px-4 py-2.5 sm:px-4 sm:py-3",
      )}>
        {assistant ? <ChatTraceList language={language} pending={Boolean(message.pending)} trace={message.trace} /> : null}
        {showStatus && !hasTrace ? (
          <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Loader2 className="size-3 animate-spin text-primary" />
            <span>{message.status}</span>
          </div>
        ) : null}
        <div className="chat-message-content prose prose-sm dark:prose-invert max-w-none break-words prose-headings:font-semibold prose-headings:tracking-tight prose-headings:mt-4 prose-headings:mb-2 prose-headings:first:mt-0 prose-p:my-1.5 prose-p:text-inherit prose-pre:my-2.5 prose-pre:rounded-xl prose-code:text-primary prose-strong:text-inherit prose-ul:my-1.5 prose-ol:my-1.5 prose-li:my-0.5 prose-li:text-inherit prose-table:my-3">
          {assistant ? (
            <Suspense fallback={<p className="whitespace-pre-wrap">{showStatus && message.content === message.status ? "" : message.content}</p>}>
              <ChatMarkdown
                content={showStatus && message.content === message.status ? "" : message.content}
                images={message.renderedImages}
                language={language}
                pending={Boolean(message.pending)}
              />
            </Suspense>
          ) : (
            <p className="m-0 whitespace-pre-wrap">{message.content}</p>
          )}
        </div>
        {assistant && !message.pending ? <ChatSources language={language} message={message} /> : null}
        <div className={cn("mt-2 flex items-center gap-1.5", assistant ? "text-muted-foreground/75" : "justify-end text-current/70")}>
          <span className="text-[11px] tabular-nums">{message.createdAt}</span>
          {message.content && !showStatus ? <CopyButton
            text={message.content}
            className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
          /> : null}
        </div>
      </div>
    </div>
  );
});
