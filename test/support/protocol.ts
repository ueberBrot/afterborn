import { createHash, hash } from "node:crypto";

import { z } from "zod";

const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const text = z.string();
const name = text.min(1);
const flag = z.boolean();
const strings = z.array(name);

const forbiddenHost = String.raw`@%/?#\\\s:[\]<>|^\x00-\x1f\x7f`;
const hostname = `[^${forbiddenHost}-][^${forbiddenHost}]*`;
const ipv6 = z.regexes.ipv6.source.slice(1, -1);

const port =
  /^0*(?:[1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/u.source.slice(
    1,
    -1
  );

const cloneUrl = new RegExp(
  String.raw`^https://(?:${hostname}|\[${ipv6}\])(?::${port})?/[^?#\\\s\x00-\x1f\x7f]+$`,
  "u"
);

const answers = z
  .array(z.strictObject({ key: name, value: z.json() }))
  .optional();

const rules = z
  .array(
    z.strictObject({
      kind: z.enum(["include", "exclude", "rename", "replace"]),
      position: z.int().positive(),
      matched: z.int().nonnegative(),
    })
  )
  .optional();

const owners = z.array(
  z.strictObject({
    source: name,
    path: name,
    strategy: z.enum([
      "three-way",
      "create-only",
      "preserve",
      "manual",
      "replace",
      "append-unique",
      "deep-merge",
      "managed-block",
    ]),
    start: name.optional(),
    end: name.optional(),
    keys: strings.optional(),
  })
);

const file = z.strictObject({
  path: name,
  origin: name,
  owner: name,
  mode: z.enum(["100644", "100755", "120000"]),
  blob: oid,
  strategy: name,
  parts: z
    .array(
      z.strictObject({
        owner: name,
        origin: name,
        blob: oid,
        rules: z.array(z.int().positive()).optional(),
      })
    )
    .optional(),
  introduced: z.array(oid).optional(),
  rules: z.array(z.int().positive()).optional(),
});

const source = z.strictObject({
  id: name,
  repo: name,
  kind: z.enum(["git", "directory"]),
  subdir: name,
  dest: name,
  renderer: name,
  selector: text,
  version: text,
  recipe: name.optional(),
  depends_on: strings.optional(),
  skip: strings.optional(),
  bindings: z
    .array(z.strictObject({ key: name, source: name, answer: name }))
    .optional(),
  answers,
});

const migrations = z.array(
  z.strictObject({
    id: name,
    at: name,
    kind: z.enum(["rename-answer", "rename-path"]),
    from: name,
    to: name,
  })
);

const templateTask = z.strictObject({
  id: name,
  runtime: z.literal("lua"),
  phase: z.enum(["prepare", "post"]),
  input: name,
  output: name,
  scriptHash: sha256,
  inputHash: sha256.optional(),
  outputBlob: oid.optional(),
});

const reviewBase = z.strictObject({
  source: name,
  revision: oid,
  workspace: z.literal("isolated-memory"),
});

const preparation = templateTask.extend({
  phase: z.literal("prepare"),
  inputHash: sha256,
});

const preparedTask = preparation.extend({ outputBlob: oid });

const report = templateTask
  .omit({ inputHash: true, outputBlob: true })
  .extend({ phase: z.literal("post") });

const reporting = reviewBase.extend({
  task: report.extend({ inputHash: sha256 }),
  head: oid,
  destination: name,
});

const previewTask = z.discriminatedUnion("state", [
  reviewBase.extend({
    state: z.literal("required"),
    approval: sha256,
    task: preparation.omit({ outputBlob: true }),
  }),
  reviewBase.extend({ state: z.literal("prepared"), task: preparedTask }),
  reviewBase.extend({ state: z.literal("deferred"), task: report }),
]);

const recordedReport = reporting.extend({
  revision: z.union([oid, z.literal("unavailable")]),
});

const taskReview = z.discriminatedUnion("state", [
  reviewBase.extend({
    state: z.literal("missing"),
    approval: sha256,
    head: oid,
    task: preparedTask,
  }),
  reviewBase.extend({
    state: z.literal("deferred"),
    head: oid,
    task: report,
  }),
  reporting.extend({ state: z.literal("ready"), approval: sha256 }),
  recordedReport.extend({ state: z.literal("unknown"), approval: sha256 }),
  recordedReport.extend({
    state: z.enum(["acknowledged", "failed", "completed"]),
  }),
]);

const sources = z.array(
  z.strictObject({
    source,
    answers,
    rules,
    revision: oid,
    label: name,
    recipe_blob: oid.optional(),
    tasks: z.array(templateTask).optional(),
    template_version: name.optional(),
    migrations: migrations.optional(),
  })
);

const template = z.union([
  z.strictObject({ passed: strings.min(1) }),
  z.strictObject({
    name,
    migrations: migrations.optional(),
    renderer: name,
    files: z.int().nonnegative(),
    tests: z.int().nonnegative(),
    compatibility: z
      .strictObject({
        native: flag,
        requirements: strings,
        root: name,
        suffix: text,
      })
      .optional(),
    rules: z.int().nonnegative(),
    version: text.optional(),
    tasks: z.array(templateTask),
    questions: z.array(
      z.strictObject({
        key: name,
        kind: name,
        description: text,
        required: flag,
        secret: flag,
        when: text,
        pattern: text,
        minimum: z.number().optional(),
        maximum: z.number().optional(),
        initial: z.json().optional(),
        choices: z.array(z.json()).optional(),
        labels: strings.optional(),
      })
    ),
  }),
]);

const revisions = z.array(
  z.strictObject({
    id: name,
    from: oid,
    to: oid,
    kind: z.enum([
      "unchanged",
      "snapshot",
      "selector",
      "rebind",
      "renderer",
      "recipe",
      "moved_tag",
      "advance",
      "downgrade",
      "rewritten_history",
    ]),
    review: flag,
    migrations: migrations.optional(),
  })
);

const changedRevision = {
  properties: { kind: { not: { const: "unchanged" } } },
};

const hasUpdate = (rows: z.infer<typeof revisions>) =>
  rows.some((row) => row.kind !== "unchanged");

const stages = z.array(
  z.strictObject({
    path: name,
    side: z.enum(["base", "local", "upstream"]),
    mode: name,
    blob: oid,
  })
);

const consistentStages = (row: {
  conflicts: string[];
  stages: z.infer<typeof stages>;
}) => {
  const paths = new Set(row.stages.map((stage) => stage.path));

  return (
    paths.size === row.conflicts.length &&
    new Set(row.conflicts).size === paths.size &&
    row.conflicts.every((path) => paths.has(path))
  );
};

const consistentTasks = (row: {
  sources: z.infer<typeof sources>;
  tasks?: z.infer<typeof previewTask>[] | undefined;
}) => {
  const declared = row.sources.flatMap((pin) =>
    (pin.tasks ?? []).map((task) => ({
      revision: pin.revision,
      source: pin.source.id,
      task,
    }))
  );

  const views = row.tasks ?? [];

  return (
    views.length === declared.length &&
    views.every((view, index) => {
      const pin = declared[index];

      return (
        pin !== undefined &&
        pin.source === view.source &&
        pin.revision === view.revision &&
        JSON.stringify(pin.task) === JSON.stringify(view.task)
      );
    })
  );
};

const planFields = z.strictObject({
  schemaVersion: z.literal(1),
  planId: oid,
  project: oid,
  branch: name,
  baseHead: oid,
  inputLock: oid,
  selectedSources: strings
    .refine((ids) => new Set(ids).size === ids.length)
    .meta({ uniqueItems: true }),
  tasks: z.array(previewTask).optional(),
  owners: owners.optional(),
  decisions: z
    .array(
      z.strictObject({ path: name, choice: z.enum(["local", "upstream"]) })
    )
    .optional(),
  actions: z.array(
    z.strictObject({
      path: name,
      kind: z.enum(["metadata", "add", "delete", "modify"]),
      owners: strings,
      strategy: text,
      local: z.enum(["edited", "unchanged"]),
      upstream: z.literal("edited"),
      outcome: z.enum(["apply", "merged", "conflict", "preserve"]),
      reason: name,
    })
  ),
  conflicts: strings,
  drift: z
    .array(
      z.strictObject({
        path: name,
        local: z.enum(["edited", "deleted", "unchanged"]),
      })
    )
    .optional(),
  reviewedEntries: oid,
  proposedLock: oid,
  expectedTree: z.union([oid, z.literal("")]),
  changed: flag,
  gitVersion: name,
  sources,
  revisions,
  stages,
});

const topic = z.strictObject({ name, text, summary: name });

const options = z.array(
  z.strictObject({ flag: name, value: text, repeatable: flag, summary: name })
);

const pending = z.strictObject({
  pending: z.literal(true),
  canAbort: flag,
  advice: name,
  operationId: oid,
  conflicts: strings,
  owned: flag,
  before: oid,
  stages,
});

const complete = z.strictObject({
  changed: z.literal(true),
  planId: oid,
  before: oid,
  after: oid,
  acceptedLock: oid,
});

const previewFile = z
  .strictObject({
    path: name,
    blob: oid,
    digest: sha256,
    text: z.string().max(262_144),
  })
  .refine(({ text: contents, digest, blob }) => {
    const bytes = Buffer.from(contents);

    if (
      bytes.length > 262_144 ||
      bytes.includes(0) ||
      bytes.toString() !== contents ||
      hash("sha256", bytes) !== digest
    ) {
      return false;
    }

    const id = createHash(blob.length === 40 ? "sha1" : "sha256")
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest("hex");

    return id === blob;
  });

const init = z.discriminatedUnion("changed", [
  z
    .strictObject({
      changed: z.literal(false),
      controls: strings,
      files: z.array(file),
      preview: previewFile.optional(),
      omitted: strings.optional(),
      tasks: z.array(previewTask).optional(),
      reviewId: sha256.optional(),
      sources,
    })
    .refine(consistentTasks)
    .refine(
      ({ files, preview }) =>
        !preview ||
        files.some(
          (item) =>
            item.path === preview.path &&
            item.blob === preview.blob &&
            item.mode !== "120000"
        )
    ),
  z.strictObject({ changed: z.literal(true), after: oid, sources }),
]);

const consistentRevisions = (plan: z.infer<typeof planFields>) => {
  const selected = new Set(plan.selectedSources);

  const targets = new Map(
    plan.sources.map((pin) => [pin.source.id, pin.revision])
  );

  const reported = new Set(plan.revisions.map((change) => change.id));

  if (
    targets.size !== plan.sources.length ||
    reported.size !== plan.revisions.length
  ) {
    return false;
  }

  return (
    plan.selectedSources.every((id) => reported.has(id)) &&
    plan.revisions.every((change) => {
      if (targets.get(change.id) !== change.to) {
        return false;
      }

      if (selected.has(change.id)) {
        return change.kind !== "rebind";
      }

      return change.kind === "rebind" && change.from === change.to;
    })
  );
};

const conflictAction = { properties: { outcome: { const: "conflict" } } };

const cleanPreview = planFields
  .extend({
    actions: planFields.shape.actions
      .refine((items) => items.every((entry) => entry.outcome !== "conflict"))
      .meta({ not: { contains: conflictAction } }),
    conflicts: strings.length(0),
    stages: stages.length(0),
    expectedTree: oid,
  })
  .refine(consistentTasks)
  .refine(
    (plan) =>
      plan.changed ||
      plan.tasks?.some((task) => task.state === "required") !== true
  );

const selectedRevisions = {
  anyOf: [
    { properties: { selectedSources: { maxItems: 0 } } },
    { properties: { revisions: { minItems: 1 } } },
  ],
};

const cleanPlan = cleanPreview
  .refine(consistentRevisions)
  .meta(selectedRevisions);

const layerPreview = cleanPreview
  .safeExtend({ revisions: revisions.length(0) })
  .refine(
    ({ sources: pins }) =>
      new Set(pins.map((pin) => pin.source.id)).size === pins.length
  );

const wouldConflict = planFields
  .extend({
    changed: z.literal(true),
    actions: planFields.shape.actions
      .refine((items) => items.some((entry) => entry.outcome === "conflict"))
      .meta({ contains: conflictAction }),
    conflicts: strings.min(1),
    stages: stages.min(1),
    expectedTree: z.literal(""),
  })
  .refine(consistentStages)
  .refine(consistentRevisions)
  .refine(consistentTasks)
  .refine((proposal) => {
    const actions = new Set(
      proposal.actions
        .filter((action) => action.outcome === "conflict")
        .map((action) => action.path)
    );

    return (
      actions.size === proposal.conflicts.length &&
      proposal.conflicts.every((path) => actions.has(path))
    );
  })
  .meta(selectedRevisions);

export const planSchema = z.union([cleanPlan, wouldConflict]);

const update = z.union([
  cleanPlan,
  complete,
  z.strictObject({ changed: z.literal(false), planId: oid, after: oid }),
]);

const shared = {
  schemaVersion: z.literal(1),
  offline: flag,
  nextActions: z.array(z.strictObject({ argv: strings.min(1), reason: name })),
};

const success = {
  ...shared,
  status: z.literal("ok"),
  exitCode: z.literal(0),
  diagnostics: z.array(
    z.strictObject({
      code: name,
      severity: z.literal("warning"),
      message: name,
    })
  ),
};

const response = <const C extends string, S extends z.ZodType>(
  command: C,
  result: S
) => z.strictObject({ ...success, command: z.literal(command), result });

const failure = z.strictObject({
  ...shared,
  command: name,
  status: z.literal("error"),
  exitCode: z.literal([1, 2, 3, 4, 5, 6, 7, 130]),
  diagnostics: z
    .array(
      z.strictObject({
        code: name,
        message: name,
        severity: z.literal("error"),
        fix: name,
        projectState: z.enum(["unchanged", "inspect"]),
      })
    )
    .min(1),
  result: z.null(),
});

const catalog = z.strictObject({
  kind: z.literal("catalog"),
  entries: z.array(
    z.strictObject({
      name,
      repo: name,
      description: text,
      subdir: text,
      renderer: text,
      selector: text,
      version: text,
    })
  ),
});

const proposalFields = z.strictObject({
  title: name,
  body: name,
  diff: text,
  owners: z.array(
    z.strictObject({
      source: name,
      paths: z.int().nonnegative(),
      merged: z.int().nonnegative(),
      preserved: z.int().nonnegative(),
      conflicts: z.int().nonnegative(),
    })
  ),
});

const blockedProposal = proposalFields.extend({
  branch: z.literal(""),
  commit: z.literal(""),
});

const proposalState = (plan: z.infer<typeof cleanPlan>) => {
  if (!plan.changed) {
    return "unchanged";
  }

  if (plan.tasks?.some((task) => task.state === "required") === true) {
    return "preparation";
  }

  if (
    (plan.decisions?.length ?? 0) > 0 ||
    plan.revisions.some((change) => change.review)
  ) {
    return "review";
  }

  return "preview";
};

const proposal = z.union([
  proposalFields
    .extend({
      plan: cleanPlan,
      outcome: z.enum(["preview", "created", "reused"]),
      branch: name,
      commit: oid,
    })
    .refine(
      (row) =>
        row.branch === `afterborn/update-${row.commit}` &&
        proposalState(row.plan) === "preview"
    ),
  blockedProposal
    .extend({
      plan: cleanPlan,
      outcome: z.enum(["preparation", "review", "unchanged"]),
    })
    .refine((row) => proposalState(row.plan) === row.outcome),
]);

const installation = z.strictObject({
  manager: z.enum(["native", "homebrew", "npm", "bun"]),
  launcher: name.optional(),
  path: name,
  currentVersion: name,
  argv: strings,
});

const answered = z.discriminatedUnion("command", [
  response("registry", catalog),
  response(
    "cache",
    z
      .strictObject({
        mode: z.enum(["info", "preview", "pruned"]),
        areas: z.array(
          z.strictObject({
            kind: name,
            files: z.int().nonnegative(),
            bytes: z.int().nonnegative(),
          })
        ),
        current: z.int().nonnegative(),
        busy: z.int().nonnegative(),
        candidates: z.int().nonnegative(),
        reclaimableBytes: z.int().nonnegative(),
        removed: z.int().nonnegative(),
      })
      .refine((row) =>
        row.mode === "pruned"
          ? row.removed === row.candidates
          : row.removed === 0
      )
  ),
  response(
    "search",
    z.discriminatedUnion("kind", [
      catalog,
      z.strictObject({
        kind: z.literal("provider"),
        provider: z.enum([
          "github",
          "gitlab",
          "codeberg",
          "gitea",
          "forgejo",
          "azure",
          "bitbucket",
          "bitbucket-dc",
        ]),
        pages: z.int().min(1).max(8),
        truncated: flag,
        entries: z
          .array(
            z.strictObject({
              name,
              repo: z
                .url({ protocol: /^https$/u, abort: true })
                .regex(cloneUrl)
                .refine((value) => {
                  const url = new URL(value);

                  return !(
                    url.username ||
                    url.password ||
                    url.search ||
                    url.hash
                  );
                }),
            })
          )
          .max(100),
      }),
    ])
  ),
  response("init", init),
  response("template", template),
  response(
    "task",
    z.union([
      z.strictObject({ tasks: z.array(taskReview) }),
      z.strictObject({
        prepared: sha256,
        digest: sha256,
        reviewRequired: z.literal(true),
      }),
    ])
  ),
  response("adopt", z.union([layerPreview, complete])),
  response("add", z.union([layerPreview, complete])),
  response("remove", z.union([layerPreview, complete])),
  response("update", update),
  response(
    "export",
    z.strictObject({
      planId: oid,
      blob: oid,
      bytes: z.int().nonnegative(),
      path: name,
    })
  ),
  response("plan", cleanPlan),
  response("propose", proposal),
  response("diff", z.strictObject({ plan: cleanPlan, diff: text })),
  response(
    "outdated",
    z.strictObject({
      changed: z.literal(false),
      revisions: revisions
        .refine((rows) => !hasUpdate(rows))
        .meta({ not: { contains: changedRevision } }),
    })
  ),
  response("check", z.strictObject({ verified: z.literal(true) })),
  response("list", z.strictObject({ sources })),
  response(
    "status",
    z.union([
      pending.refine(consistentStages),
      z.strictObject({ pending: z.literal(false), dirty: flag, head: oid }),
    ])
  ),
  response(
    "explain",
    z.union([
      z.strictObject({
        owners,
        entry: file,
        local: name,
        revision: oid,
        rules: rules.unwrap(),
      }),
      z.strictObject({ local: z.literal("unmanaged") }),
    ])
  ),
  response("version", z.strictObject({ version: name })),
  response(
    "doctor",
    z.strictObject({
      version: name,
      git: name,
      mergeBase: z.literal(true),
      treeAttributes: z.literal(true),
      batchObjects: z.literal(true),
    })
  ),
  response(
    "help",
    z.strictObject({
      help: name,
      commands: z.array(
        z.strictObject({
          name,
          options,
          usage: name,
          summary: name,
          effect: z.enum(["read", "fetch", "preview", "serve", "write"]),
          group: name,
          guide: name,
          examples: strings.min(1),
        })
      ),
      globalOptions: options,
    })
  ),
  response(
    "guide",
    z.union([topic, z.strictObject({ topics: z.array(topic) })])
  ),
  response(
    "upgrade",
    installation.extend({
      targetVersion: name.optional(),
      outcome: z.enum(["preview", "available", "current", "upgraded"]),
    })
  ),
  response(
    "uninstall",
    installation.extend({ outcome: z.enum(["preview", "uninstalled"]) })
  ),
]);

const conflict = {
  status: z.literal("would_conflict"),
  exitCode: z.literal(4),
};

const commands = [
  ...answered.options.map((schema) => schema.shape.command.value),
  "mcp",
] as const;

const problemReply = failure
  .extend({ command: z.enum([...commands, "unknown"]) })
  .refine((reply) => {
    if (reply.command !== "unknown") {
      return true;
    }

    return reply.exitCode === 2 && reply.diagnostics[0]?.code === "USAGE";
  });

export const responseSchema = z.union([
  problemReply,
  answered,
  response(
    "update",
    pending
      .extend({
        conflicts: strings.min(1),
        stages: stages.min(1),
        owned: z.literal(true),
      })
      .refine(consistentStages)
  ).extend({
    status: z.literal("pending_conflict"),
    exitCode: z.literal(4),
  }),
  response(
    "update",
    z.strictObject({ pending: z.literal(false), after: oid })
  ).extend({ status: z.literal("aborted") }),
  response(
    "outdated",
    z.strictObject({
      changed: z.literal(true),
      revisions: revisions
        .refine(hasUpdate)
        .meta({ contains: changedRevision }),
    })
  ).extend({ status: z.literal("outdated"), exitCode: z.literal([0, 3]) }),
  response("plan", wouldConflict).extend(conflict),
  response(
    "propose",
    blockedProposal.extend({
      plan: wouldConflict,
      outcome: z.literal("conflict"),
    })
  ).extend(conflict),
  response("diff", z.strictObject({ plan: wouldConflict, diff: text })).extend(
    conflict
  ),
  response("update", wouldConflict).extend(conflict),
]);

export const commandSchemas = () => {
  const [, standard, ...special] = responseSchema.options;
  const variants = [...standard.options, ...special];

  return Object.fromEntries(
    commands.toSorted().map((command) => {
      const ok = variants.filter(
        (item) => item.shape.command.value === command
      );

      return [
        command,
        z.union([failure.extend({ command: z.literal(command) }), ...ok]),
      ];
    })
  );
};

export const parseReply = (
  output: string,
  exitCode: number,
  command?: string
) => {
  let data: unknown;

  try {
    data = JSON.parse(output, (_key: string, value: z.core.util.JSONType) => {
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
        throw new RangeError("Number outside the supported JSON range.");
      }

      return value;
    });
  } catch {
    throw new TypeError("Expected a single JSON response from Afterborn.");
  }

  const parsed = responseSchema.safeParse(data);

  if (!parsed.success) {
    throw new TypeError(
      "Afterborn returned an invalid response or an unsupported schema."
    );
  }

  const reply = parsed.data;

  const mismatch = command !== undefined && reply.command !== command;

  if (reply.exitCode !== exitCode || mismatch) {
    throw new TypeError(
      "Afterborn returned an inconsistent command, status or exit code."
    );
  }

  return reply;
};
