import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { ToastProvider } from "./components/common/Toast";
import { AuthProvider } from "./lib/auth";
import { ColorSchemeProvider } from "./lib/color-scheme";
import { GlassAppearanceProvider } from "./lib/glass-appearance";
import App from "./App";
import { i18n, normalizeLanguage } from "./i18n";
import { I18nProvider } from "./i18n/react";
import { completeLongbridgeOAuth } from "./lib/api/config";
import { ApiHttpError } from "./lib/api/transport";
import "./index.css";

const root = createRoot(document.getElementById("root")!);
if (window.location.pathname === "/callback") {
  const params = new URLSearchParams(window.location.search);
  window.history.replaceState(null, "", window.location.pathname);
  const copy = i18n[normalizeLanguage(navigator.language)].config.longbridgeOAuth;
  const showResult = (message: string, detail?: string) => root.render(
    <main className="mx-auto max-w-md p-8">
      <h1 className="mb-3 text-xl font-semibold">Longbridge OAuth</h1>
      <p role="status">{message}</p>
      {detail && <p className="mt-2 text-sm text-muted-foreground">{detail}</p>}
    </main>,
  );
  const state = params.get("state");
  if (state && (params.has("code") || params.has("error"))) {
    showResult(copy.callbackProcessing);
    // 放在 React 生命周期以外，StrictMode 也只交换一次授权码。
    void completeLongbridgeOAuth(state, params.get("code"), params.get("error"))
      .then(() => showResult(copy.callbackSuccess))
      .catch((error: unknown) => showResult(copy.callbackFailed,
        error instanceof ApiHttpError && error.status === 400 ? error.message : undefined));
  } else {
    showResult(copy.callbackFailed);
  }
} else root.render(
  <StrictMode>
    <AppErrorBoundary>
      <I18nProvider language={normalizeLanguage(navigator.language)}>
        <ColorSchemeProvider>
          <ToastProvider>
            <GlassAppearanceProvider>
              <AuthProvider>
                <App />
              </AuthProvider>
            </GlassAppearanceProvider>
          </ToastProvider>
        </ColorSchemeProvider>
      </I18nProvider>
    </AppErrorBoundary>
  </StrictMode>,
);
