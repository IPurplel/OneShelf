# The interface

React and TypeScript, built with Vite. Hand-written CSS, no component library.

```
npm run dev      # http://localhost:5173, asks the server named in vite.config.ts
npx tsc --noEmit && npx vitest run && npx vite build
```

`/dev/parts` in the development build shows every shared part in every state, light and dark; the button at the top
turns the language and with it the direction. A change to a part is not done before it was looked at there.

## Where things are

| | |
|---|---|
| `src/styles` | `tokens.css` is the one list of colours, sizes and distances. Then `base`, `controls`, `surfaces`, `works`, `shell`, `panels`: shared rules, loaded first. |
| `src/components` | The shared parts below. They know nothing about a screen. |
| `src/features/x` | One folder for each screen, with its own `x.css`, which comes after the shared rules and so wins without tricks. |
| `src/app` | The frame: accounts, routes, top bar, bottom tabs, live events, page titles, the place on the page. |
| `src/api` | The one way to the server. |
| `src/i18n/strings.ts` | Every word a person reads, in English and Arabic. |

## Parts

**Pressing.** `Button` (`primary` once on a screen; `ghost`, `danger`; `busy` keeps its words and the focus).
`LinkButton` when it goes somewhere. `IconButton` always has a `label`, which is also its tooltip. `MenuButton` and
`Menu` for what one thing can do: beside the button on a desk, from below on a phone.

**Choosing.** `Tabs` with `TabPanel` for views of one thing. `Toggle` in `Toggles` for filters. `Switch` for a setting
that changes at once. `Select` when there are too many for tabs.

**Writing.** `TextField`, `PasswordField` (say `new-password` or `current-password`), `SearchField`; `Field` around any
other control. In a `Dialog` or `Sheet` the first of them takes `autoFocus`; a bare `<input autoFocus>` gets nothing there. `hint` for what cannot be guessed, `problem` for what is wrong and how to put it right.

**Above the page.** `Sheet` for more to see or choose, `Dialog` for one question, `ConfirmDialog` before something that
cannot be taken back. Never one on top of another.

**Saying.** `Notice` on the page, for what needs an answer or can be read later. `toast` for a short word after an
action that leaves no other trace. `Empty` for a place with nothing in it, with the one thing to do. `Skeleton`,
`WorkGridSkeleton`, `WorkRowSkeleton` while waiting: the shape of what comes, in its size.

**Works.** `WorkCard` is a cover on the ledge, a title and one useful line. The whole card is the link; everything else
goes into `menu` (the button on a desk, a long press in the hand). `WorkGrid` for many, with `ViewPicker` and
`useWorkView`; `WorkRow` for one shelf that goes on sideways; `WorkLead` first in a row, for the book you are in.
`Ledge` alone under anything else that stands. `AccountBook` is an account. Covers only through `Cover`: it decides
which few load at a time.

## Rules

- Logical sides only (`inline-start`, never `left`). Look at it in Arabic and in English.
- Anything a person or a source can name may be 200 letters without a space. Give its box `min-inline-size: 0` and let
  it wrap or be cut; the page must never scroll sideways, at 320 px either.
- A name in a heading or on a card stands in a `<bdi>`: its own direction inside, its neighbours' side outside. `dir="auto"`
  on the block would turn the side as well; it is for running text.
- A grid that scrolls (`overflow: auto`) needs `grid-auto-rows: max-content`, or it squeezes what scrolls inside it.
- Colour is never the only sign. What can be pressed is at least 44 px high. Focus is always visible.
- Nothing moves by itself, and nothing at all when the person asked for less motion.
- Language, direction and theme are decided in the head of `index.html` and of `public/offline.html`, before anything is
  drawn. `firstPaint.test.tsx` holds them to what the app does. A change to the offline page needs a new number in `sw.js`.
- Numbers, dates, percents and plurals through `useI18n()`.
- Ask the server through `api` or `apiFetch`, never `fetch`: they say whose page this is. What is kept on the device and
  belongs to a person goes through `personal` in `lib/storage.ts`, never straight into `localStorage`.
- What only an account manager may do is hidden from everyone else (`useAccounts().account.is_manager`).

## Words

Plain words, as said at home. A button says what happens: "Download", then "Downloaded". An error says what happened and
the one thing to do. An empty place says what it is for. No jokes, no exclamation marks, no "please", no strings of
"A · B · C": two facts are a sentence or two lines. Arabic is written, not translated: simple
written words that everybody reads, no dialect (`register.test.ts` knows the usual ones).
