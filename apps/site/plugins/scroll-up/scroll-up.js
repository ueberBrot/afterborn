{
  const guides = location.origin + document.currentScript.dataset.path;
  let keyboard = false;

  const notice = ({ type }) => {
    keyboard = type === "keydown";
  };

  addEventListener("keydown", notice, { capture: true });
  addEventListener("pointerdown", notice, { capture: true });

  addEventListener("pageswap", ({ activation, viewTransition }) => {
    const url = activation?.entry.url ?? "";

    const opensTop =
      activation?.navigationType === "push" &&
      url.startsWith(guides) &&
      !url.includes("#");

    const covered = document.querySelector(":popover-open, dialog[open]");

    if (!viewTransition || !opensTop || covered || scrollY < innerHeight / 2) {
      return;
    }

    if (keyboard) {
      viewTransition.skipTransition();
    } else {
      sessionStorage.setItem("scroll-up", scrollY);
      viewTransition.types.add("scroll-up");
    }
  });

  addEventListener("pagereveal", ({ viewTransition }) => {
    const height = sessionStorage.getItem("scroll-up");
    sessionStorage.removeItem("scroll-up");

    if (height && viewTransition) {
      document.documentElement.style.setProperty("--scrolled", `${height}px`);
      viewTransition.types.add("scroll-up");
    }
  });
}
