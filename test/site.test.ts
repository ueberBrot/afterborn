import { describe, expect, it } from "vite-plus/test";

import {
  advance,
  begin,
  cancel,
  validName,
} from "../apps/site/src/lineage/history.ts";
import story from "../apps/site/src/story.json";

describe("Interactive service update", () => {
  it("replays the CLI example through abort, resolution and the next release", () => {
    const start = begin();
    const v31 = advance(start);
    const conflict = advance(v31);
    const restored = cancel(conflict);
    const resolved = advance(advance(restored), story.resolved.name);
    const next = advance(resolved);

    expect([
      start,
      v31,
      conflict,
      restored,
      resolved,
      next,
      advance(next),
    ]).toStrictEqual([
      { ...story.local, step: "local" },
      { ...story.clean, step: "clean" },
      { ...story.stages.project, step: "conflict" },
      { ...story.aborted, step: "aborted" },
      { ...story.resolved, step: "resolved" },
      { ...story.next, step: "next" },
      start,
    ]);
  });

  it.each([story.stages.template.name, story.base.name])(
    "takes a clean change for %s without a false conflict",
    (name) => {
      const selected = advance(advance(begin(), name));

      expect(selected).toStrictEqual({
        ...story.stages.template,
        step: "agreed",
      });
      expect(advance(selected).name).toBe(story.stages.template.name);
    }
  );

  it("preserves valid local names and all three resolution choices", () => {
    for (let length = 2; length <= 48; length += 1) {
      const name = `a${"0-".repeat(24).slice(0, length - 1)}`;
      const v31 = advance(begin(), name);
      const conflict = advance(v31);

      expect(conflict.step).toBe("conflict");
      expect(cancel(conflict).name).toBe(name);

      for (const draft of [
        name,
        story.stages.template.name,
        story.resolved.name,
      ]) {
        expect(advance(advance(conflict, draft))).toStrictEqual({
          step: "next",
          name: draft,
          version: 3,
        });
      }
    }
  });

  it("keeps the previous values if a name does not fit the recipe", () => {
    const start = begin();
    const conflict = advance(advance(start));

    for (const name of [
      "",
      "x",
      "-sample",
      "1service",
      "Order",
      "a".repeat(49),
      "../test",
      "a b",
      "a\nb",
      "øø",
      "<i>",
    ]) {
      expect(validName(name)).toBeFalsy();
      expect(advance(start, name)).toBe(start);
      expect(advance(conflict, name)).toBe(conflict);
    }

    expect(cancel(start)).toBe(start);
  });
});
