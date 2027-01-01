/** Leaving the page for good: everything in memory goes with it, which is what a change of account needs. */
export const page = {
  reload: () => window.location.reload(),
  goHome: () => window.location.assign("/"),
};
