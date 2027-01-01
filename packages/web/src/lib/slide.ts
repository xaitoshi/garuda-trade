// Sliding selection indicators, the way Pilot moves its nav pill and side picker: each segmented control gets its
// active child's box as CSS variables, and a ::before in pilot-theme.css glides between positions. One observer
// covers every control on every page, so components keep their plain `.on` markup.
const SELECTOR = ".tabs, .mnav, .seg, .seg2, .tabs2, .tb, .tf, .flt, .sw";
const ACTIVE = ":scope > .on, :scope > .active, :scope > button.chip.on";

const last = new WeakMap<HTMLElement, string>();
type Box = [number, number, number, number] | null;
const read = (el: HTMLElement): Box => {
  const on = el.querySelector<HTMLElement>(ACTIVE);
  return on ? [on.offsetLeft, on.offsetTop, on.offsetWidth, on.offsetHeight] : null;
};
function place(el: HTMLElement, box: Box) {
  const key = String(box);
  if (last.get(el) === key) return;
  last.set(el, key);
  const s = el.style;
  if (!box) {
    s.setProperty("--sw", "0px");
    return;
  }
  ["--sx", "--sy", "--sw", "--sh"].forEach((k, i) => s.setProperty(k, `${box[i]}px`));
  // Enable the transition only after the first placement, so a page never animates in from the left edge.
  if (!el.dataset.slide) requestAnimationFrame(() => (el.dataset.slide = "ready"));
}

export function installSlidingIndicators() {
  let queued = false;
  const all = () => {
    queued = false;
    // Read every box first, then write: mixing the two makes the browser lay the page out again for each control.
    const els = [...document.querySelectorAll<HTMLElement>(SELECTOR)], boxes = els.map(read);
    els.forEach((el, i) => place(el, boxes[i]!));
  };
  const schedule = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(all);
    }
  };
  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
  window.addEventListener("resize", schedule);
  document.fonts?.ready.then(schedule);
  schedule();
}
