const { documentElement: page } = document;
const timing = { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
const running = new WeakMap<HTMLElement, Animation>();

document.addEventListener(
  "keydown",
  () => {
    page.dataset.input = "keyboard";
  },
  { capture: true }
);

document.addEventListener(
  "pointerdown",
  () => {
    delete page.dataset.input;
  },
  { capture: true, passive: true }
);

export const moves = () =>
  page.dataset.input !== "keyboard" &&
  matchMedia("(prefers-reduced-motion: no-preference)").matches;

const grow = (box: HTMLElement, from: number, to: number) => {
  const animation = box.animate(
    { height: [`${from}px`, `${to}px`], overflow: ["clip", "clip"] },
    timing
  );

  running.set(box, animation);

  return animation;
};

/** Changes a box, then lets its height follow. A second change starts from the height on screen. */
export const resize = (box: HTMLElement, change: () => void) => {
  const from = box.offsetHeight;
  running.get(box)?.cancel();
  change();
  const to = box.offsetHeight;

  if (from !== to && moves()) {
    grow(box, from, to);
  }
};

for (const tab of document.querySelectorAll<HTMLElement>(
  "starlight-tabs [aria-selected=true]"
)) {
  const list = tab.closest("[role=tablist]");

  if (list) {
    list.scrollLeft = tab.offsetLeft - (list.clientWidth - tab.offsetWidth) / 2;
  }
}

document.addEventListener(
  "click",
  ({ target }) => {
    const box =
      target instanceof Element && target.closest("[role=tab]")
        ? target.closest<HTMLElement>("starlight-tabs")
        : null;

    if (!box || !moves()) {
      return;
    }

    const from = box.offsetHeight;
    requestAnimationFrame(() => {
      running.get(box)?.cancel();
      const to = box.offsetHeight;

      if (from !== to) {
        grow(box, from, to);
      }
    });
  },
  { capture: true }
);

const closing = new WeakSet<HTMLElement>();

const open = (details: HTMLDetailsElement) => {
  const peers = [
    ...document.querySelectorAll<HTMLDetailsElement>("details[name][open]"),
  ].filter((peer) => peer !== details && peer.name === details.name);

  const group = [details, ...peers].map((box) => {
    const from = box.offsetHeight;
    running.get(box)?.cancel();

    return { box, from };
  });

  closing.delete(details);
  details.open = true;

  for (const { box, from } of group) {
    grow(box, from, box.offsetHeight);
  }
};

const close = (details: HTMLDetailsElement, summary: HTMLElement) => {
  const from = details.offsetHeight;
  running.get(details)?.cancel();
  closing.add(details);
  const edges = details.offsetHeight - details.clientHeight;
  const animation = grow(details, from, summary.offsetHeight + edges);

  animation.addEventListener("finish", () => {
    closing.delete(details);
    details.open = false;
  });
};

if (!CSS.supports("interpolate-size", "allow-keywords")) {
  document.addEventListener("click", (event) => {
    const summary =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("summary")
        : null;

    const details = summary?.parentElement;

    if (!summary || !(details instanceof HTMLDetailsElement) || !moves()) {
      return;
    }

    event.preventDefault();

    if (details.open && !closing.has(details)) {
      close(details, summary);
    } else {
      open(details);
    }
  });
}
