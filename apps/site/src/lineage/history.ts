import story from "../story.json";

const afterRename = { release: "v3.2.0", label: "Preview next update" };

export const phases = {
  local: {
    release: "v3.0.0",
    message: "Choose a service name, then preview v3.1.0.",
    label: "Preview update",
  },
  clean: {
    release: "v3.1.0",
    message:
      "The version went from 1 to 2. Your name stayed. In v3.2.0 the template changes the name.",
    label: "Try v3.2.0",
  },
  conflict: {
    release: "v3.1.0",
    message:
      "Both sides changed the name. Choose the one to keep, write your own, or abort.",
    label: "",
  },
  aborted: {
    release: "v3.1.0",
    message: "Your project is back at v3.1.0. You can try the conflict again.",
    label: "Retry conflict",
  },
  resolved: {
    ...afterRename,
    message:
      "Your project now uses the name you chose. See whether v3.3.0 keeps it.",
  },
  agreed: {
    ...afterRename,
    message: "You and the template chose the same name. There's no conflict.",
  },
  incoming: {
    ...afterRename,
    message: "Only the template changed the name. Git can apply it directly.",
  },
  next: {
    release: "v3.3.0",
    message:
      "The file now has version=3. Your project keeps the name from v3.2.0.",
    label: "Start again",
  },
};

type Phase = keyof typeof phases;

export interface Demo {
  step: Phase;
  name: string;
  version: number;
}

export const begin = () => ({ step: "local", ...story.local }) satisfies Demo;

export const validName = (name: string) => /^[a-z][a-z0-9-]{1,47}$/u.test(name);

export const advance: (state: Demo, draft?: string) => Demo = (
  state,
  draft = state.name
) => {
  switch (state.step) {
    case "local": {
      return validName(draft)
        ? { step: "clean", name: draft, version: story.clean.version }
        : state;
    }

    case "clean":
    case "aborted": {
      const { base, template } = story.stages;

      if (state.name === base.name) {
        return { step: "incoming", ...template };
      }

      if (state.name === template.name) {
        return { step: "agreed", ...template };
      }

      return { ...state, step: "conflict" };
    }

    case "conflict": {
      return validName(draft)
        ? { step: "resolved", name: draft, version: story.resolved.version }
        : state;
    }

    case "resolved":
    case "incoming":
    case "agreed": {
      return { step: "next", name: state.name, version: story.next.version };
    }

    case "next": {
      return begin();
    }

    default: {
      return state;
    }
  }
};

export const cancel = (state: Demo) =>
  state.step === "conflict"
    ? ({
        step: "aborted",
        name: state.name,
        version: story.aborted.version,
      } satisfies Demo)
    : state;
