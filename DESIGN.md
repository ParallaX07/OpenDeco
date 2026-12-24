# Deco Panel design system

The visual and layout rules for the web app. Tokens live in `src/client/index.css`; this file says how to use them. Layout and behaviour follow the Deco app, the visuals are our own.

## Sources

- `docs/app-ui-notes.md`: the record of the Deco app's screens on an M4 (plus two online help images). The notes are the design source. Sampled colours there are guidance only.
- PedroGrilo (MIT) page layouts and Atlantis UX ideas (status line, "Release for the app", typed confirmations), restyled to this file.
- `docs/parity.md` for what the app's menu holds. Our own menu tree is `src/client/features/more/menu.ts`.

## What we match / what we never copy

**Improve, don't just copy:** the app is the starting point, not the target. Where a layout, flow or control can be clearer, faster or easier one-handed, do it better. Keep the app's setting names; its menu order and nesting do not bind us.

**Match:** the three-section navigation (Overview · Clients · More; no Security tab), setting and screen names, grouped-list anatomy, sub-page app bar (back, title, Save greyed until dirty, `+`, overflow), radio rows for choices, segmented IPv4 | IPv6, empty state plus one button, bottom sheets for creation flows, confirmations for risky actions, the status card and topology view.

**Never copy:** TP-Link or Deco logos and wordmark, the app icon, product photos or renders, the app's illustrations, the app's icon set, the hero art. We use our own name ("Deco Panel"), **lucide** icons, and our own simple drawing of a generic round mesh unit (a circle with a soft ring and a status dot) for topology nodes. The About screen says the panel is unofficial and not affiliated with TP-Link.

## The look: Quiet

One plane, no cards. Space and hairlines separate things; size and weight say what matters; colour is only for actions, state and problems.

- **Three levels per screen:** the current state or key number, then the settings or list, then details. Destructive actions come last and stand apart. One primary button per view.
- **Subtext has to earn its place.** Keep a helper line only if someone would get stuck or do the wrong thing without it: a consequence, why a control is off, where else to change something, a time zone. One short line. Never restate the title. Warnings, typed confirmations and Keep Changes / Revert texts are safety copy: don't trim them.

## Colour

Semantic tokens only. Outside `src/client/index.css`, use token classes (`bg-app`, `bg-surface`, `bg-surface-2`, `text-ink`, `text-ink-muted`, `border-line`, `bg-raised`, `bg-brand text-brand-fg`, `text-brand-ink`, `text-ok`, `text-warn`, `text-danger`, `text-tag-me`). No hex, no `bg-white`/`text-white`/`bg-black`, no Tailwind palette colours. The shadcn variables (`--primary`, `--ring`, `--card`, `--sidebar-*`, ...) map onto these, so shadcn components follow the theme. The `.dark` class goes on `<html>` (the shadcn variables resolve through `var()` on that element).

| Token | Role | Light | Dark |
|---|---|---|---|
| `app` (= `surface`) | the page, one plane | white | near-black |
| `raised` | sheets, dialogs, popovers, toasts | white | one step lighter |
| `surface-2` | fields, tiles, secondary buttons, hover and current item | pale grey | two steps lighter |
| `ink` / `ink-muted` | text, primary button / secondary text, row icons | near-black / grey | near-white / grey |
| `line` | hairlines | pale grey | dark grey |
| `brand` + `brand-fg` | switch, radio and checkbox on, focus ring. Not buttons | teal | light teal |
| `brand-ink` | links and text actions | dark teal | light teal |
| `ok` / `warn` / `danger` | status dot, caution, destructive or failed | green / amber / red | same, brighter |
| `tag-me` | "Me", as plain text | teal | cyan |
| `chart-1` to `chart-5` | chart series only (traffic `chart-2`, connected devices `chart-3`) | | |

Download and upload are plain `ink`: the arrow tells them apart. Signal bars are muted, and only a weak signal is `danger`.

Theme follows the system (`prefers-color-scheme`) with a manual override (system / light / dark) held in the Zustand `ui` store and applied as the `dark` class on `<html>`. Status is never colour alone: pair the dot with text or an icon.

**Contrast (WCAG AA, checked with oklch to sRGB relative luminance, lowest of `app` / `raised` / `surface-2`):** light `ink` 15.9, `ink-muted` 5.5, `brand-ink` 5.6, `ok` 6.0, `warn` 5.8, `danger` 5.4, `tag-me` 5.0; button text on `ink` 18.1, `brand-fg` on `brand` 5.2, `chart-2` 4.6 and `chart-3` 4.2 on `app` (lines and bars need 3). Dark `ink` 14.5, `ink-muted` 6.3, `brand-ink` 7.1, `ok` 9.1, `warn` 9.9, `danger` 5.4, `tag-me` 8.8; button text on `ink` 17.8, `brand-fg` on `brand` 7.9, `chart-2` 8.3, `chart-3` 8.1. Re-run the check when a value changes.

## Type

Geist Variable (`font-sans`, installed). Use tabular numerals (`tabular-nums`) for speeds, counts, IPs, MACs and times so values don't jitter.

| Use | Size / weight |
|---|---|
| Page title | 26px, 550, tracking -0.025em |
| Status sentence (Overview) | 19px, regular |
| Key number | 44px, 350, tracking -0.045em, unit 16px beside it |
| Section label | 14px, 500, `ink-muted` |
| Row title | 15px, 550 |
| Row value, secondary, helper, field label | 13px, `ink-muted` |
| Field text | 16px (smaller makes iOS zoom) |

Nothing under 12px.

## Spacing, radius, elevation

- 4px base unit. Page gutter 16px on phones, 32px from `md`. 28px above a section label, nothing between rows of a group. Row padding 16px sideways, min height 56px.
- **Rows run full bleed:** the group is pulled out by the gutter (`-mx-4`) and rows pad it back, so row text lines up with the page title and the hover fill has room.
- Radius: fields and buttons 12px (`rounded-lg`), sheets, cards and dropdowns 14px (`rounded-2xl`). Nothing pill-shaped but switches and dots.
- No shadows on the page. Popovers, dialogs, sheets and toasts may use a soft one.
- Column width is set once, by `pageWidth` in `components/shell/nav.ts`: 44rem for settings, 80rem for Overview, Clients and Monthly Report. Screens never set their own.

## Components

- **Group and rows:** `Card`, `groupClass`, `SectionLabel`, `InfoRow`, `ChoiceRow` and `SwitchRow` from `features/ipv6/rows.tsx`. Plain 20px `ink-muted` icon, title, value at the right, chevron if it opens something. The hairline starts at the text, not under the icon.
- **Switch, radio, checkbox:** `brand` when on. **Tabs** have a sliding pill (`raised` on a `surface-2` track); toggle groups crossfade.
- **Buttons:** primary = `ink` with `app` text; secondary = `surface-2`; text action = `brand-ink`; destructive = `danger` text, solid `danger` only on the final confirm. 48px on forms.
- **Fields:** `surface-2`, no border, 48px, label above. Never inside another `surface-2` box.
- **Client row:** name, "Deco · band", addresses; at the right a fixed-width speed column (↓ over ↑, "Idle" when both are 0) and the signal.
- **Topology:** globe, then outlined circles with a status dot and an outlined count badge, joined by hairlines, names beneath.
- **Tiles** (More): `surface-2`, muted icon, `ink` label that never truncates.
- **Sheets:** `raised` bottom sheet on phones (Base UI Drawer: drag down to dismiss), with title, close and primary action; from `md` up the same content, and every confirmation, opens as a 400px card that grows out of the clicked control and shrinks back into it (`DialogContent`, placed by `lib/clicked.ts`). A confirmation that follows a form opens in the form's place; with no click to hang from (browser Back) the card hangs from the page title. On desktop nothing opens in the middle of the screen or slides in from its side; only a short confirmation on a phone is a centred box. Under a card the backdrop is half as strong. A choice inside a form is a step in the same sheet (`FormDialog` `onBack`), never a second sheet on top. The backdrop is `scrim`, which darkens in both themes.
- **Choice lists** (`OptionPicker`): a bottom sheet with radio rows on phones; from `md` up a dropdown that hangs from the row that opened it, a check on the current choice. Inside a form they are a step in the card.
- **Empty state:** our own simple line drawing or a lucide icon, one short line, one button.
- **Skeletons:** `surface-2` blocks sized exactly like the final content (same row height, same card count where known), no spinner-only screens.
- **Toasts:** sonner via shadcn for action results, errors and validation. Forms pass `toastFirstFieldError` to `handleSubmit`.
- **Typed confirmation:** for disruptive writes. States what will happen and for how long, requires typing the confirmation word, confirm button stays disabled until it matches, destructive style.
- **Write status toast.** One sonner toast per write job, id `write-job-<id>`, updated in place so it never stacks. States, each icon + text, never colour only: *sending* / *verifying* (loading, cannot be swiped away), *router busy* (countdown "retrying in 12 s"), *done* (success, fades after the linger), *restored* (warning, "restored the previous value", stays until closed), *failed* (error, reason, stays until closed). Bound to the Zustand `jobs` store via `useJobSync`.
- **Session banner** (same reserved region family; one line, icon + text + optional action): *connected* (one quiet line, no box), *Deco app holds the session* with a **Release for the app** action and a backing-off note, *login locked* (`danger`, "re-enter the password" action), *read-only: firmware changed* (`warn`, explains probe rerun), *writes stopped* (`danger`, after a failed verify). Only a notice that needs attention gets a fill. The header also says "Live" or "Demo" and "Changes on" or "Read-only"; the write areas are in its popover.

## Responsive layout

Tailwind default breakpoints. Same routes and components at every width; only the arrangement changes.

- **Phone (< `md`, 768px):** bottom tab bar, three tabs: **Overview · Clients · More**, icon over label, active = `ink`, others `ink-muted`. Tab roots have a large title. Sub-pages use an app bar with back chevron, title, optional right action. Creation and detail flows are bottom sheets. Primary actions sit in the lower half (one-handed reach).
- **Tablet (`md` to `lg`):** collapsible icon rail on the left (same three sections plus the More tree on expand), content in one column up to ~720px, creation flows and confirmations are cards at the clicked control; client detail stays a bottom sheet.
- **Desktop (>= `lg`, 1024px):** persistent left sidebar (the three sections, the More groups under it; parents fold and open themselves for the current page). A top bar holds the session banner and mode chip. List screens are **master/detail**: list left (~360-420px), detail pane right instead of a sheet. Overview is two columns: status and topology, then clients. Everything is left aligned beside the sidebar.
- **Check every screen at 360, 768, 1024, 1440 and 1920px wide. No horizontal scroll at any width** (long values truncate or wrap; tables become stacked rows on phones).

## Behaviour rules

- **No layout shift:** reserve status lines and the write/session regions; width-stable controls (fixed-width toggles, tabular numerals, buttons that keep width while loading); `keepPreviousData` (`placeholderData`) on changing query keys; skeletons sized like content; overlays (toasts, sheets, popovers) instead of inserting blocks into flow.
- **Touch and reach:** 44px minimum targets, comfortable spacing between destructive and normal actions, primary action low on phones.
- **Safe areas:** bottom bar and sheets pad with `env(safe-area-inset-bottom)`, headers with `env(safe-area-inset-top)`; `viewport-fit=cover`.
- **Focus:** visible 2px `ring` (brand) focus ring on every interactive element, keyboard order follows visual order, dialogs trap focus.
- **Freshness:** say nothing while data is fresh; "Showing last known data from ..." when it is not.
- **Dates and times:** day, month, year ("7 Dec 2026"), never month first, never an `en-US` date string. Router schedules (bedtime, reboot, LED, Wi-Fi) are shown as the router reports them, labelled with the router's zone ("23:00 Europe/London").
- **Unavailable features** stay in the menu, greyed, labelled "not on this Deco" or "coming".
- **Secrets** (WAN IP, Wi-Fi password, MACs) are masked by default with an explicit reveal.

## Motion

Motion explains a change; it never decorates. Durations and easings are tokens in `src/client/index.css`. Never type a raw ms, a cubic-bezier or `transition-all`.

| Token | Value | For |
|---|---|---|
| `ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | anything entering or leaving |
| `ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | anything moving or resizing in place |
| `--dur-press` | 100ms | press |
| `--dur-in` / `--dur-out` | 180 / 144ms | cards, confirmations, dropdowns, popovers, crossfades |
| `--dur-move` | 200ms | switch, tab pill, chevron, reveal |
| `--dur-sheet-in` / `--dur-sheet-out` | 300 / 240ms | sheets |
| `--stagger` | 30ms | rows settling, eight steps at most |

- Exits run 20% shorter than entrances. No bounce or overshoot.
- Popovers and cards grow from 0.95 out of their trigger and go back into it. Sheets follow the finger with no easing while held, and resist when pulled past the top.
- Buttons scale to 0.97 on press. A switch thumb stretches 12% while pressed.
- Swapped icons (eye, check) crossfade with a slight blur. Revealed addresses wipe in. The success icon pulses once.
- **Rows settle only when data first replaces a skeleton** (`useEntrance`). Polling, sorting and coming back to a cached screen never animate.
- `prefers-reduced-motion` is handled once, globally: states change at once, with no movement.
