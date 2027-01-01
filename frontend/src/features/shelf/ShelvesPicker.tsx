import { type ComponentProps, lazy, Suspense } from "react";

// It arrives when it is asked for: most visits to a work never open it.
const ShelvesSheet = lazy(() => import("./ShelvesSheet").then((m) => ({ default: m.ShelvesSheet })));

/** Which of your shelves a work stands on. */
export const ShelvesPicker = (props: ComponentProps<typeof ShelvesSheet>) => <Suspense fallback={null}><ShelvesSheet {...props} /></Suspense>;
