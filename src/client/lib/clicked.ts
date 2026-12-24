// What was last clicked on the page, so a card or dropdown can grow out of it, and give
// focus back to it. A click inside an open card does not count: a confirmation that
// follows a form opens where the form was.
const POPUPS = "[data-slot=dialog-content],[data-slot=dropdown-menu-content],[data-sonner-toaster]";

let clicked: HTMLElement | null = null;
let at = 0;

if (typeof document !== "undefined") {
  // Enter and Space on a control arrive as clicks too.
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest<HTMLElement>("button,a,[role=switch]");
      if (!el) return;
      at = Date.now();
      if (!el.closest(POPUPS)) clicked = el;
    },
    true,
  );
}

// Older than this and something else opened the card, such as the browser's Back button.
const FRESH_MS = 1500;

export function clickedElement(): HTMLElement | null {
  const visible = clicked?.isConnected && clicked.getClientRects().length > 0;
  if (visible && Date.now() - at < FRESH_MS) return clicked;
  return document.querySelector<HTMLElement>("main h1");
}
