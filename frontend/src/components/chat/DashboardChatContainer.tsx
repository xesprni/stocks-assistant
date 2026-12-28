import { lazy, Suspense, useEffect, useRef } from "react";

import type { ConfirmFn } from "@/components/common/ConfirmDialog";
import { PageFallback } from "@/components/shell/PageFallback";
import { useChatRunController } from "@/hooks/useChatRunController";
import { CHAT_AUTO_SCROLL_THRESHOLD, useConversations } from "@/hooks/useConversations";
import type { AppLanguage } from "@/i18n";

const ChatPage = lazy(() => import("@/pages/ChatPage").then((module) => ({ default: module.ChatPage })));

function isChatScrolledToBottom(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= CHAT_AUTO_SCROLL_THRESHOLD;
}

export interface DashboardChatContainerProps {
  active: boolean;
  confirmAction: ConfirmFn;
  displayName: string;
  expanded: boolean;
  language: AppLanguage;
  onActiveSessionChange?: (sessionId: string | null) => void;
  onClose?: () => void;
  onEnsureOverview?: () => void;
  onToggleExpanded: () => void;
  productAnalyticsEnabled: boolean;
}

/**
 * 独立承载聊天会话与流式状态，避免输入按键和 60fps SSE 增量帧触发根组件、顶栏与首页看板整树重渲染。
 */
export function DashboardChatContainer({
  active,
  confirmAction,
  displayName,
  expanded,
  language,
  onActiveSessionChange,
  onClose,
  onEnsureOverview,
  onToggleExpanded,
  productAnalyticsEnabled,
}: DashboardChatContainerProps) {
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollChatRef = useRef(true);
  const onActiveSessionChangeRef = useRef(onActiveSessionChange);
  onActiveSessionChangeRef.current = onActiveSessionChange;
  const onEnsureOverviewRef = useRef(onEnsureOverview);
  onEnsureOverviewRef.current = onEnsureOverview;

  const chatHistory = useConversations(active, language);
  const messages = chatHistory.activeConversation?.messages ?? [];
  const activeConvId = chatHistory.activeId;

  useEffect(() => {
    onActiveSessionChangeRef.current?.(activeConvId);
  }, [activeConvId]);

  const {
    prompt,
    setPrompt,
    activeIsSending,
    canSteer,
    handleSend,
    handleStopStreaming,
    handleCancelInput,
    handleResumeInputQueue,
    isInputBusy,
    inputError,
    inputRetryMode,
  } = useChatRunController({
    chatHistory,
    language,
    productAnalyticsEnabled,
    onSendStart(resuming) {
      shouldAutoScrollChatRef.current = true;
      if (!resuming) onEnsureOverviewRef.current?.();
    },
  });

  useEffect(() => {
    if (!active || !shouldAutoScrollChatRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      if (!shouldAutoScrollChatRef.current) return;
      const element = chatScrollRef.current;
      if (element) {
        element.scrollTop = element.scrollHeight;
      } else {
        endRef.current?.scrollIntoView({ block: "end" });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [messages, active]);

  useEffect(() => {
    shouldAutoScrollChatRef.current = true;
    const frame = window.requestAnimationFrame(() => {
      const element = chatScrollRef.current;
      if (element) element.scrollTop = element.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeConvId]);

  function handleChatScroll() {
    const element = chatScrollRef.current;
    if (!element) return;
    shouldAutoScrollChatRef.current = isChatScrolledToBottom(element);
  }

  return (
    <Suspense fallback={<PageFallback />}>
      <ChatPage
        chatScrollRef={chatScrollRef}
        confirmAction={confirmAction}
        displayName={displayName}
        embedded
        endRef={endRef}
        expanded={expanded}
        handleChatScroll={handleChatScroll}
        handleSend={handleSend}
        handleStopStreaming={() => { void handleStopStreaming(); }}
        isSending={activeIsSending}
        canSteer={canSteer}
        isInputBusy={isInputBusy}
        inputError={inputError}
        inputRetryMode={inputRetryMode}
        handleCancelInput={handleCancelInput}
        handleResumeInputQueue={handleResumeInputQueue}
        language={language}
        messages={messages}
        onClose={onClose}
        onToggleExpanded={onToggleExpanded}
        prompt={prompt}
        chatHistory={chatHistory}
        setPrompt={setPrompt}
      />
    </Suspense>
  );
}
