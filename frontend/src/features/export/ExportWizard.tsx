import { lazy, type ComponentProps, Suspense } from "react";

const ExportDialog = lazy(() => import("./ExportDialog").then((file) => ({ default: file.ExportDialog })));

/** Fetched when it is asked for: few people copy files out, and everybody opens the page that offers it. */
export function ExportWizard(props: ComponentProps<typeof ExportDialog>) {
  return <Suspense fallback={null}><ExportDialog {...props} /></Suspense>;
}
