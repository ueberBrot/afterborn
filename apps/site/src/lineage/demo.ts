import { moves, resize } from "../motion.ts";
import story from "../story.json";
import { advance, begin, cancel, phases, validName } from "./history.ts";
import type { Demo } from "./history.ts";

const part = (root: HTMLElement, selector: string) => {
  const node = root.querySelector<HTMLElement>(selector);

  if (!node) {
    throw new Error(`Missing demonstration control ${selector}`);
  }

  return node;
};

export const mountDemo = (root: HTMLElement) => {
  const form = part(root, "form");
  const input = form.querySelector("input");

  if (!input) {
    return;
  }

  const label = part(form, "label");
  const message = part(form, ".verdict");
  const submit = part(form, "[type=submit]");
  const choices = part(form, ".decisions");
  const abort = part(form, "[data-abort]");
  const name = part(root, "[data-name]");
  const removed = part(root, ".removed");
  const file = part(root, ".file");
  const branches = [...root.querySelectorAll<SVGGElement>("[data-release]")];
  let state: Demo = begin();

  const render = (next: Demo) => {
    const { step } = next;
    const { message: result, release, label: action } = phases[step];
    const conflict = step === "conflict";
    const changed = step === "clean" || step === "next";
    state = next;
    root.dataset.step = step;

    const current = branches.findIndex(
      (node) => node.dataset.release === release
    );

    for (const [index, branch] of branches.entries()) {
      branch.toggleAttribute("data-applied", index <= current);
      branch.toggleAttribute(
        "data-conflict",
        conflict && index === current + 1
      );
    }

    message.textContent = result;
    input.setCustomValidity("");
    input.value = state.name;
    label.hidden = step !== "local";
    input.disabled = label.hidden;
    part(label, "span").textContent = "Service name";
    submit.hidden = conflict;
    submit.textContent = action;
    abort.hidden = !conflict;
    choices.hidden = !conflict;
    part(form, "[type=reset]").hidden = step === "next";
    part(root, "[data-name-row]").hidden = conflict;
    part(root, ".stages").hidden = !conflict;
    part(root, "[data-project]").textContent = state.name;
    part(root, "[data-revision]").textContent = release;
    name.textContent = state.name;
    part(root, "[data-version]").textContent = String(state.version);
    part(root, "[data-before]").textContent = String(state.version - 1);
    removed.hidden = !changed;
    part(root, "[data-version-row]").classList.toggle("added", changed);
    part(root, "[data-sign]").textContent = changed ? "+" : "5";
  };

  const display = (next: Demo) => {
    const fromKeyboard =
      document.activeElement?.matches(":focus-visible") === true;

    resize(file, () => {
      render(next);
    });

    if (!fromKeyboard && moves()) {
      const row =
        next.step === "clean" || next.step === "next"
          ? "[data-version-row]"
          : "[data-name-row]";

      const changed = part(root, next.step === "conflict" ? ".stages" : row);

      for (const node of [changed, message]) {
        node.animate(
          [
            { opacity: 0.2, translate: "0 4px" },
            { opacity: 1, translate: "0 0" },
          ],
          { duration: 240, easing: "cubic-bezier(.23,1,.32,1)" }
        );
      }
    }

    if (state.step === "local") {
      if (fromKeyboard || matchMedia("(pointer: fine)").matches) {
        input.focus();
      } else {
        message.focus({ preventScroll: true });
      }
    } else if (state.step === "conflict") {
      part(choices, "[data-local]").focus();
    } else {
      submit.focus();
    }
  };

  input.addEventListener("input", () => {
    input.setCustomValidity("");

    if (state.step === "local") {
      name.textContent = input.value;
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();

    if (!input.disabled && !validName(input.value)) {
      input.setCustomValidity(
        "Use 2 to 48 lowercase letters, digits or hyphens. Start with a letter."
      );
      input.reportValidity();

      return;
    }

    display(advance(state, input.value));
  });
  form.addEventListener("reset", (event) => {
    event.preventDefault();
    display(begin());
  });
  abort.addEventListener("click", () => {
    display(cancel(state));
  });
  part(choices, "[data-local]").addEventListener("click", () => {
    display(advance(state));
  });
  part(choices, "[data-incoming]").addEventListener("click", () => {
    display(advance(state, story.stages.template.name));
  });
  part(choices, "[data-edit]").addEventListener("click", () => {
    resize(file, () => {
      submit.hidden = false;
      submit.textContent = "Use this name";
      label.hidden = false;
      choices.hidden = true;
      input.disabled = false;
    });
    input.value = story.resolved.name;
    part(label, "span").textContent = "Resolved name";
    input.focus();
    input.select();
  });
  render(state);
  form.hidden = false;
};
