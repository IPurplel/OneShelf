import type { ReactNode } from "react";

import { useOnReturn, useReachable } from "@/api/connection";
import { Button } from "@/components/Button";
import { Empty } from "@/components/Empty";
import { useI18n } from "@/i18n/i18n";
import { BackToWork } from "./BackToWork";
import { TopBar } from "./ReaderBars";

/** The place of a page that is on its way: as tall as the screen, so nothing moves when the page takes it. */
export function PageWaiting() {
  const { t } = useI18n();
  return <div className="reader__frame reader__page--skeleton reader__waiting" role="status">
    <span className="reader__waitingNote">{t("reader.opening")}</span>
  </div>;
}

/** The reader before it is known what the chapter is: its own frame and its way back, and the page's place. */
export function ReaderWaiting({ title, unit, back }: { title?: string; unit?: string | null; back: string }) {
  return (
    <div className="reader reader--black" data-resolved-theme="dark">
      <TopBar title={title ?? ""} chapter={unit} back={back} />
      <div className="reader__stage"><PageWaiting /></div>
    </div>
  );
}

/** When there is nothing to read here: what happened, in the middle, and the ways on. */
export function ReaderSays({ title, unit, back, onLeave, children }: {
  title?: string; unit?: string | null; back: string; onLeave?: () => void; children: ReactNode;
}) {
  return (
    <div className="reader reader--plain">
      <TopBar title={title ?? ""} chapter={unit} back={back} onLeave={onLeave} />
      <div className="reader__say">{children}</div>
    </div>
  );
}

type Failure = { back: string; onLeave?: () => void; message: string; retry: () => void };

/** It could not be opened: why, trying again, and the way back. Without a connection it tries by itself once there is one. */
export function Failed({ message, retry, back, onLeave }: Failure) {
  const { t } = useI18n();
  const reachable = useReachable();
  useOnReturn(retry);
  return <div role="alert">
    <Empty title={t(reachable ? "read.failed" : "read.noConnection")} action={<>
      <Button variant="primary" onClick={retry}>{t("reader.retry")}</Button>
      <BackToWork to={back} onLeave={onLeave} />
    </>}>{!reachable ? t("read.noConnection.help") : message === "offline" ? t("state.offline") : message}</Empty>
  </div>;
}

/** The same, before there is a reader around it. */
export function CannotRead({ title, unit, ...failure }: Failure & { title?: string; unit?: string | null }) {
  return <ReaderSays title={title} unit={unit} back={failure.back} onLeave={failure.onLeave}><Failed {...failure} /></ReaderSays>;
}
