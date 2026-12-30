import story from "../story.json";

export const phases = {
  local: {
    release: "v3.0.0",
    message: "Try a service name, then preview the v3.1.0 template.",
    label: "Preview update",
  },
  clean: {
    release: "v3.1.0",
    message:
      "The file’s version changes from 1 to 2. Your name stays. See what happens when the template changes the name too.",
    label: "Edit the same line",
  },
  conflict: {
    release: "v3.1.0",
    message:
      "Both sides changed the name. Choose the one to keep, write your own, or abort.",
    label: "",
  },
  aborted: {
    release: "v3.1.0",
    message: "Restored the project to v3.1.0. You can try the conflict again.",
    label: "Retry conflict",
  },
  resolved: {
    release: "v3.2.0",
    message:
      "Your project now uses the name you chose. See whether v3.3.0 keeps it.",
    label: "Preview next update",
  },
  agreed: {
    release: "v3.2.0",
    message:
      "Git can use the template name directly. Only one side changed it, or both sides agree.",
    label: "Preview next update",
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

      if (state.name === base.name || state.name === template.name) {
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
