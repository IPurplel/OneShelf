import { Component, type ErrorInfo, type ReactNode } from "react";

import { DIRECTION, STRINGS, type Language } from "@/i18n/strings";

/** Read directly: what broke may be the very part that hands out the words. */
function savedLanguage(): Language {
  return document.documentElement.lang === "ar" ? "ar" : "en";
}

/**
 * When drawing a page fails: say so, in words, with the one thing to do.
 * One stands around the whole interface and one around each page inside the frame, so the way to every other page stays.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Uncaught rendering error:", error, info.componentStack);
  }

  render() {
    if (!this.state.broken) return this.props.children;
    const language = savedLanguage();
    const words = STRINGS[language];
    return (
      <div className="empty" role="alert" lang={language} dir={DIRECTION[language]}>
        <h1 className="empty__title">{words["error.boundary.title"]}</h1>
        <p className="empty__body">{words["error.boundary.body"]}</p>
        <div className="empty__actions">
          <button type="button" className="button button--primary" onClick={() => window.location.reload()}>
            {words["error.boundary.reload"]}
          </button>
        </div>
      </div>
    );
  }
}
