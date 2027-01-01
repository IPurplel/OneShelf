import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { FIRST_ACCOUNT, setAccount } from "@/api/account";
import { ApiError, api, guardWithPassword, listenForAccountTrouble, writesSettled } from "@/api/client";
import { connection } from "@/api/connection";
import type { Account, AccountsResponse } from "@/api/types";
import { Button } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { toast } from "@/components/Toast";
import { PasswordFirst } from "@/features/profiles/PasswordFirst";
import { WhoScreen } from "@/features/profiles/WhoScreen";
import { useI18n } from "@/i18n/i18n";
import { page } from "@/lib/page";

type Accounts = {
  /** Who is reading. */
  account: Account;
  accounts: readonly Account[];
  /** False with a server from before accounts: then there is one reader, who may do everything. */
  supported: boolean;
  canCreate: boolean;
  /** The first account still has the name OneShelf gave it. */
  setupRequired: boolean;
  /** Before someone else can join, a manager has to set a password. */
  managerPasswordRequired: boolean;
  /** Ask again after accounts were changed here. */
  refresh: () => Promise<void>;
  /** Saves where the person is, signs out and starts again at "Who is reading?". */
  switchAccount: () => Promise<void>;
};

const ONLY_READER: Account = { id: FIRST_ACCOUNT, name: "", icon: "book", color: "pine", is_manager: true, is_protected: false };
const WITHOUT_ACCOUNTS: Accounts = {
  account: ONLY_READER, accounts: [ONLY_READER], supported: false, canCreate: false, setupRequired: false,
  managerPasswordRequired: false,
  refresh: async () => {}, switchAccount: async () => {},
};
const AccountContext = createContext<Accounts>(WITHOUT_ACCOUNTS);

const RESTARTED = "oneshelf.restarted";
const TOO_SOON_MS = 5000;
const SAVE_MS = 3000;
const DECLINED_MS = 5000;

/** Starts the page again, unless that has just been done: a page that reloads for ever helps nobody. */
function restart(): boolean {
  try {
    if (Date.now() - Number(window.sessionStorage.getItem(RESTARTED) ?? 0) < TOO_SOON_MS) return false;
    window.sessionStorage.setItem(RESTARTED, String(Date.now()));
  } catch {
    // Without a memory for it, reload: being in the wrong account is worse.
  }
  page.reload();
  return true;
}

const FirstStart = lazy(() => import("@/features/profiles/FirstStart").then((m) => ({ default: m.FirstStart })));
const FIRST_START = "oneshelf.firstStart";

/** Asked once on a device, and never over a book that was opened by its address. */
function firstStartIsDue(): boolean {
  if (window.location.pathname.startsWith("/read/")) return false;
  try { return window.localStorage.getItem(FIRST_START) === null; } catch { return true; }
}
function putFirstStartOff() {
  try { window.localStorage.setItem(FIRST_START, "later"); } catch { /* then it is asked again the next time */ }
}

/** Tells the other tabs of this browser that somebody else may be reading now: nothing of the last one stays on a screen. */
const CHANGED = "oneshelf.accountChanged";
function tellOtherTabs() {
  try { window.localStorage.setItem(CHANGED, String(Date.now())); } catch { /* they notice with their next request */ }
}

type Phase = "asking" | "away" | "choosing" | "in" | "leaving";

/**
 * Who is reading, settled before anything personal is asked for. It stands above the live channel, so that no stream
 * and no screen of one account survives into the next: a change of account always starts the whole page again.
 */
export function AccountProvider({ children }: { children: ReactNode }) {
  const { t, errorText } = useI18n();
  const [phase, setPhase] = useState<Phase>("asking");
  const [known, setKnown] = useState<AccountsResponse | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Once something of an account has been on the screen, another one may only come in with a fresh page.
  const used = useRef(false);

  const ask = useCallback(async () => {
    try {
      const answer = await api.get<AccountsResponse>("/api/profiles");
      setKnown(answer);
      setAccount(answer.current);
      setPhase(answer.profiles.some((each) => each.id === answer.current) ? "in" : "choosing");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setKnown(null);
        setAccount(null);
        setPhase("in");
        return;
      }
      setProblem(error instanceof ApiError ? errorText(error) : null);
      setPhase((now) => (now === "in" ? now : "away"));
    }
  }, [errorText]);
  const askAgain = useRef(ask);
  askAgain.current = ask;

  useEffect(() => { void askAgain.current(); }, []);
  useEffect(() => { if (phase === "in") used.current = true; }, [phase]);
  useEffect(() => listenForAccountTrouble((code) => {
    if (code === "PROFILE_CHANGED" && restart()) return;
    setPhase((now) => (now === "leaving" ? now : "asking"));
    void askAgain.current();
  }), []);
  useEffect(() => {
    const onChange = (event: StorageEvent) => { if (event.key === CHANGED && !restart()) void askAgain.current(); };
    window.addEventListener("storage", onChange);
    return () => window.removeEventListener("storage", onChange);
  }, []);
  useEffect(() => (phase !== "away" ? undefined : connection.subscribe(() => {
    if (connection.reachable()) void askAgain.current();
  })), [phase]);

  // Several requests can hit this at once; they wait for the same answer. After "not now", what the page merely reads
  // does not ask again at once; pressing something does.
  const gate = useRef<{ answer: Promise<boolean>; done: (set: boolean) => void } | null>(null);
  const declined = useRef(0);
  const [gateOpen, setGateOpen] = useState(false);
  const own = useRef<Account | undefined>(undefined);
  own.current = known?.profiles.find((each) => each.id === known.current);
  useEffect(() => guardWithPassword((writing) => {
    // With a password of one's own the refusal is about something else, and its words say what.
    if (own.current === undefined || own.current.is_protected) return Promise.resolve(false);
    if (!writing && Date.now() - declined.current < DECLINED_MS) return Promise.resolve(false);
    if (gate.current === null) {
      let done!: (set: boolean) => void;
      gate.current = { answer: new Promise((resolve) => { done = resolve; }), done };
      setGateOpen(true);
    }
    return gate.current.answer;
  }), []);
  const leaveGate = useCallback((set: boolean) => {
    if (set) void askAgain.current();
    else declined.current = Date.now();
    setGateOpen(false);
    gate.current?.done(set);
    gate.current = null;
  }, []);

  const [firstStart, setFirstStart] = useState(firstStartIsDue);

  const switchAccount = useCallback(async () => {
    setPhase("leaving");
    // Taking the screens away closes the stream and makes an open book save its place; then wait for that to arrive.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await writesSettled(SAVE_MS);
    try {
      await api.post("/api/profiles/sign-out");
      tellOtherTabs();
      page.goHome();
    } catch (error) {
      setPhase("in");
      toast.error(errorText(error));
    }
  }, [errorText]);

  const value = useMemo<Accounts>(() => {
    const account = known?.profiles.find((each) => each.id === known.current);
    if (known === null || account === undefined) return WITHOUT_ACCOUNTS;
    return { account, accounts: known.profiles, supported: true, canCreate: known.can_create,
             setupRequired: known.setup_required,
             managerPasswordRequired: known.manager_password_required ?? false, refresh: ask, switchAccount };
  }, [known, ask, switchAccount]);

  // Only for somebody the library lets give the first account its name; for everyone else nothing has changed.
  if (phase === "in" && firstStart && value.setupRequired && value.account.id === FIRST_ACCOUNT && value.account.is_manager) {
    return (
      <Suspense fallback={<div className="layout" aria-busy="true" />}>
        <FirstStart account={value.account} alone={value.accounts.length === 1} onNamed={ask}
                    onLater={() => { putFirstStartOff(); setFirstStart(false); }} />
      </Suspense>
    );
  }
  if (phase === "in") {
    return (
      <AccountContext.Provider value={value}>
        {children}
        {gateOpen && <PasswordFirst account={value.account} onDone={leaveGate} />}
      </AccountContext.Provider>
    );
  }
  if (phase === "choosing" && known !== null) {
    return <WhoScreen accounts={known.profiles} canCreate={known.can_create} managerPasswordRequired={known.manager_password_required ?? false} onChosen={() => {
      tellOtherTabs();
      if (used.current) page.reload();
      else void ask();
    }} />;
  }
  if (phase === "away") {
    return (
      <main className="who">
        <Empty level={1} title={t("offline.title")} action={<Button variant="primary" onClick={() => void ask()}>{t("offline.retry")}</Button>}>
          {problem ?? t("state.offline")}
        </Empty>
      </main>
    );
  }
  return <div className="layout" aria-busy="true" />;
}

export function useAccounts(): Accounts {
  return useContext(AccountContext);
}
