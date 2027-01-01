// First, so that a screen's own rules, which come with its code, stand after these and win.
import "@/styles/base.css";
import "@/styles/controls.css";
import "@/styles/surfaces.css";
import "@/styles/works.css";
import "@/styles/shell.css";
import "@/styles/panels.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { AccountProvider } from "@/app/accounts";
import { App } from "@/app/App";
import { LiveProvider } from "@/app/live";
import { NotificationProvider } from "@/app/notifications";
import { registerOfflinePage } from "@/app/pwa";
import { ThemeProvider } from "@/app/theme";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Toasts } from "@/components/Toast";
import { I18nProvider, initialLanguage } from "@/i18n/i18n";
import { loadWords } from "@/i18n/strings";
import { moveOldKeys } from "@/lib/storage";

const container = document.getElementById("root");
if (container === null) throw new Error("missing #root");
void registerOfflinePage();
moveOldKeys();
await loadWords(initialLanguage());      // asked for by index.html already

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary>
      <ThemeProvider>
        <I18nProvider>
          <BrowserRouter>
            {/* Who is reading comes before everything that is somebody's. */}
            <AccountProvider>
              <LiveProvider>
                <NotificationProvider>
                  <App />
                </NotificationProvider>
              </LiveProvider>
            </AccountProvider>
            <Toasts />
          </BrowserRouter>
        </I18nProvider>
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
);
