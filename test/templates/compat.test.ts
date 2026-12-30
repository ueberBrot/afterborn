import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { expect } from "vite-plus/test";

import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const rootName = "{{ cookiecutter.app }}";

const cookiecutterConfig = {
  app: "Ledger",
  slug: "{{ cookiecutter.app | lower }}",
  kind: ["api", "frontend"],
  enabled: true,
  _copy_without_render: ["raw", "static"],
};

const copierConfig = `app: Ledger
slug: "{{ app | lower }}"
kind:
  type: str
  choices: [api, frontend]
  default: api
enabled: true
`;

const copier = {
  name: "copier",
  marker: "copier.yaml",
  body: copierConfig,
  root: "",
  headline: "{{ app | upper }}",
  kind: "{{kind}}",
  enabled: "{{enabled}}",
  slug: "{{ slug }}",
  suffix: ".jinja",
  special: "priority",
  content: "Ledger",
};

const cookiecutter = {
  name: "cookiecutter",
  marker: "cookiecutter.json",
  body: JSON.stringify(cookiecutterConfig),
  root: `${rootName}/`,
  headline: "{{ cookiecutter.app | upper }}",
  kind: "{{cookiecutter.kind}}",
  enabled: "{{cookiecutter.enabled}}",
  slug: "{{ cookiecutter.slug }}",
  suffix: "",
  special: "static/{{ cookiecutter.app }}.txt",
  content: "{{ unchanged }}",
};

const templates = [copier, cookiecutter];

type Template = (typeof templates)[number];

const source = (world: World, model: Template, prefix = "") => {
  const { root, git, cli } = world;
  const src = path.join(root, "starter");
  const project = path.join(root, "product");
  git(root, "init", "-b", "main", src);

  const write = (name: string, text: string | Uint8Array) => {
    const file = path.join(src, prefix, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };

  const publish = (version: string) => {
    write(
      `${model.root}${model.slug}/README${model.suffix}`,
      `${model.headline} ${model.kind} ${model.enabled}\n\nsettings\nnotes\n${version}\n`
    );
    world.commitAll(src, version);
    git(src, "tag", version);

    return git(src, "rev-parse", "HEAD");
  };

  write(model.marker, model.body);

  if (model.name === "copier") {
    write("priority", "fallback");
    write("priority.jinja", "{{ app }}");
    write("cache.pyc.jinja", "unused");
    write("{{ app }}.pyo.jinja", "unused");
    write("~ignore.jinja", "{% if app %}ignored{% endif %}");
  } else {
    write(`${model.root}static/{{ cookiecutter.app }}.txt`, "{{ unchanged }}");
  }

  write(`${model.root}raw`, "{{ unresolved }}\n");
  write(`${model.root}image.bin`, new Uint8Array([0, 1, 254, 255]));
  write(`${model.root}keep`, "literal\n");
  const first = publish("v1.0.0");
  const run = (...args: string[]) => cli(project, ...args, "--agent");

  const init = (...args: string[]) =>
    cli(root, "init", src, project, "--yes", "--agent", ...args);

  const read = (name: string) =>
    readFileSync(path.join(project, name), "utf-8");

  return { src, project, init, run, write, publish, first, read };
};

const filesOf = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => path.relative(dir, path.join(file.parentPath, file.name)))
    .filter(
      (file) =>
        !file.startsWith(".git/") &&
        !["afterborn.toml", "afterborn.lock"].includes(file)
    )
    .toSorted();

const gitOnly = (world: World) => {
  const binary = world
    .run(world.root, "/bin/sh", ["-c", "command -v git"])
    .stdout.trim();

  symlinkSync(binary, path.join(world.home, "git"));
  world.env.PATH = world.home;
};

const expectPrivate = (...responses: ReturnType<World["cli"]>[]) => {
  for (const response of responses) {
    expect(response.stdout).not.toContain("NEVER-ECHO");
    expect(response.stderr).not.toContain("NEVER-ECHO");
  }
};

test.for(templates)(
  "$name renders, merges upstream and reproduces a frozen baseline without Python",
  (model, { world }) => {
    const { src, project, init, run, publish, read } = source(world, model);
    const { root, git, cli } = world;

    gitOnly(world);
    const inspect = cli(root, "template", "inspect", src, "--agent");

    expect(inspect.stdout).toContain('"native":true');
    expect(inspect.stdout).toContain(`"renderer":"${model.name}"`);
    expect(init("--dry-run").status).toBe(0);
    expect(existsSync(project)).toBeFalsy();
    expect(init().status).toBe(0);

    const verifyFiles = (headline: string, version: string) => {
      const outputs = new Map<string, Buffer>([
        [
          "ledger/README",
          Buffer.from(`${headline} api True\n\nsettings\nnotes\n${version}\n`),
        ],
        ["image.bin", Buffer.from([0, 1, 254, 255])],
        ["keep", Buffer.from("literal\n")],
        ["raw", Buffer.from("{{ unresolved }}\n")],
        [model.special, Buffer.from(model.content)],
      ]);

      expect(filesOf(project)).toStrictEqual([...outputs.keys()].toSorted());

      for (const [name, value] of outputs) {
        expect(readFileSync(path.join(project, name))).toStrictEqual(value);
      }
    };

    verifyFiles("LEDGER", "v1.0.0");

    writeFileSync(
      path.join(project, "ledger/README"),
      read("ledger/README").replace("LEDGER", "local")
    );
    git(project, "commit", "-am", "customize");
    publish("v1.1.0");

    expect(run("plan", "--save", "../review").status).toBe(0);
    expect(run("update", "--plan", "../review").status).toBe(0);

    verifyFiles("local", "v1.1.0");

    expect(run("check", "--frozen").status).toBe(0);
    expect(run("plan").stdout).toContain('"changed":false');
    expect(run("plan", "--data", "kind=unavailable").stdout).toContain(
      "INVALID_ANSWER"
    );
  }
);

test.for([
  {
    name: "Copier substitution",
    model: copier,
    file: "nested/README.md.jinja",
    body: "{{ missing }}",
    feature: "unknown Jinja variable",
  },
  {
    name: "Cookiecutter substitution",
    model: cookiecutter,
    file: `${rootName}/nested/README.md`,
    body: "{{ cookiecutter.missing }}",
    feature: "unknown Jinja variable",
  },
  {
    name: "unsupported filter",
    model: copier,
    file: "nested/README.md.jinja",
    body: "{{ app | title }}",
    feature: "Jinja filter",
  },
])(
  "$name identifies the relative file and feature without printing content",
  ({ model, file, body, feature }, { world }) => {
    const { src, project, init, publish, write } = source(world, model);
    write(file, `NEVER-ECHO ${body}\n`);
    publish("v1.1.0");

    const inspected = world.cli(
      world.root,
      "template",
      "inspect",
      src,
      "--agent"
    );

    const result = init();

    expect(inspected.stdout).toContain('"native":false');
    expect(result.stdout).toContain("UNSUPPORTED_TEMPLATE");

    for (const response of [inspected, result]) {
      expect(response.stdout).toContain("nested/README.md");
      expect(response.stdout).toContain(feature);
      expect(response.stdout).not.toContain(src);
    }

    expectPrivate(inspected, result);

    expect(existsSync(project)).toBeFalsy();
  }
);

test.for([
  {
    name: "Python hooks",
    file: "hooks/post_gen_project.py",
    value: "raise Exception('never execute')",
    model: cookiecutter,
    feature: "hooks",
  },
  {
    name: "Copier task",
    file: "copier.yaml",
    value: `${copier.body}_tasks: ["false"]\n`,
    model: copier,
    feature: "_tasks",
  },
  {
    name: "non-literal list",
    file: "copier.yaml",
    value: `${copier.body}names: [one, '{{ app }}']\n`,
    model: copier,
    feature: "question configuration",
  },
  {
    name: "inactive include",
    file: `${rootName}/invalid`,
    value:
      "{% if cookiecutter.enabled %}ok{% else %}{% include 'another' %}{% endif %}",
    model: cookiecutter,
    feature: "unsupported or unbalanced Jinja syntax",
  },
  {
    name: "block in a filename",
    file: "{% if enabled %}extra{% endif %}.jinja",
    value: "body",
    model: copier,
    feature: "Jinja block outside file contents",
  },
  {
    name: "Jinja include",
    file: "extra.jinja",
    value: "{% include 'elsewhere' %}",
    model: copier,
    feature: "unsupported or unbalanced Jinja syntax",
  },
  {
    name: "Cookiecutter block in a later choice",
    file: cookiecutter.marker,
    value: JSON.stringify({
      ...cookiecutterConfig,
      kind: ["api", "{% if cookiecutter.enabled %}NEVER-ECHO{% endif %}"],
    }),
    model: cookiecutter,
    feature: "dynamic or ambiguous choices",
  },
  {
    name: "Copier comment in a later choice",
    file: copier.marker,
    value: `${copier.body}role: {choices: [one, 'two{# NEVER-ECHO #}'], default: one}\n`,
    model: copier,
    feature: "dynamic or ambiguous choices",
  },
  {
    name: "non-string choice",
    file: cookiecutter.marker,
    value: JSON.stringify({ ...cookiecutterConfig, kind: ["api", true] }),
    model: cookiecutter,
    feature: "non-string choices",
  },
  {
    name: "Cookiecutter CRLF followed by LF",
    file: `${rootName}/mixed`,
    value: "{{ cookiecutter.app }}\r\nNEVER-ECHO\n",
    model: cookiecutter,
    feature: "mixed newlines",
  },
  {
    name: "Cookiecutter LF followed by CRLF",
    file: `${rootName}/mixed`,
    value: "{{ cookiecutter.app }}\nNEVER-ECHO\r\n",
    model: cookiecutter,
    feature: "mixed newlines",
  },
  {
    name: "Cookiecutter lone CR",
    file: `${rootName}/mixed`,
    value: "{{ cookiecutter.app }}\rNEVER-ECHO\r",
    model: cookiecutter,
    feature: "mixed newlines",
  },
  {
    name: "extension",
    file: "cookiecutter.json",
    value: JSON.stringify({
      ...cookiecutterConfig,
      _extensions: ["extra.runtime"],
    }),
    model: cookiecutter,
    feature: "_extensions",
  },
  {
    name: "glob for a literal path",
    file: "cookiecutter.json",
    value: JSON.stringify({
      ...cookiecutterConfig,
      _copy_without_render: [
        ...cookiecutterConfig._copy_without_render,
        "*.md",
      ],
    }),
    model: cookiecutter,
    feature: "path patterns",
  },
  {
    name: "global secret",
    file: "copier.yaml",
    value: `${copier.body}key: {type: str, default: NEVER-ECHO}\n_secret_questions: [key]\n`,
    model: copier,
    feature: "_secret_questions",
  },
  {
    name: "YAML octal",
    file: "copier.yaml",
    value: `${copier.body}mode: 0644\n`,
    model: copier,
    feature: "quote the YAML value to keep it as text",
  },
  {
    name: "YAML identifier wider than 64 bits",
    file: "copier.yaml",
    value: `${copier.body}account: 18446744073709551616\n`,
    model: copier,
    feature: "quote the YAML value to keep it as text",
  },
  {
    name: "empty suffix",
    file: "copier.yaml",
    value: `${copier.body}_templates_suffix: ""\n`,
    model: copier,
    feature: "template configuration",
  },
  {
    name: "secret",
    file: "copier.yaml",
    value: `${copier.body}key:\n  secret: true\n  default: NEVER-ECHO\n`,
    model: copier,
    feature: "question configuration",
  },
])(
  "$name is reported before any project write",
  ({ file, value, model, feature }, { world }) => {
    const { src, project, init, publish, write } = source(world, model);
    write(file, value);
    publish("v1.1.0");

    const inspection = world.cli(
      world.root,
      "template",
      "inspect",
      src,
      "--agent"
    );

    const result = init();

    expect(inspection.stdout).toContain('"native":false');
    expect(result.stdout).toContain("UNSUPPORTED_TEMPLATE");

    expect(inspection.stdout).toContain(feature);
    expect(result.stdout).toContain(feature);

    expectPrivate(inspection, result);

    expect(existsSync(project)).toBeFalsy();
  }
);

test("Cookiecutter preserves uniform rendered endings and mixed literal and binary bytes", ({
  world,
}) => {
  const { src, write, publish, init, read, project } = source(
    world,
    cookiecutter
  );

  const literal = "{{ unresolved }}\r\nsecond\n";
  const binary = Buffer.from([0, 13, 10, 255, 10]);
  write(`${rootName}/raw`, literal);
  write(`${rootName}/image.bin`, binary);
  write(`${rootName}/crlf`, "{{ cookiecutter.app }}\r\nsecond\r\n");
  write(`${rootName}/lf`, "{{ cookiecutter.app }}\nsecond\n");
  publish("v1.1.0");

  expect(
    world.cli(world.root, "template", "inspect", src, "--agent").stdout
  ).toContain('"native":true');
  expect(init().status).toBe(0);
  expect(read("crlf")).toBe("Ledger\r\nsecond\r\n");
  expect(read("lf")).toBe("Ledger\nsecond\n");
  expect(read("raw")).toBe(literal);
  expect(readFileSync(path.join(project, "image.bin"))).toStrictEqual(binary);
});

test.for([true, false])(
  "adoption keeps custom Copier metadata with an upstream answers filename declared %s",
  (declared, { world }) => {
    const { root, git } = world;
    const { src, project, run, write, publish, read } = source(world, copier);
    const name = "environments/primary.yaml";

    if (declared) {
      write(copier.marker, `_answers_file: ${name}\n${copier.body}`);
    }

    write(
      "{{ _copier_conf.answers_file }}.jinja",
      "{{ _copier_answers | to_nice_yaml }}"
    );
    publish("v1.0.1");
    git(root, "init", "-b", "main", project);
    mkdirSync(path.join(project, "environments"));
    mkdirSync(path.join(project, "ledger"));
    const metadata = `_src_path: ${JSON.stringify(pathToFileURL(src).href)}\n_commit: v1.0.1\napp: Ledger\nslug: ledger\nkind: api\nenabled: true\n`;
    writeFileSync(path.join(project, name), metadata);
    writeFileSync(
      path.join(project, "ledger/README"),
      "custom api True\n\nsettings\nnotes\nv1.0.1\n"
    );
    world.commitAll(project, "legacy project");
    const args = ["adopt", src, "--metadata", name];

    expect(run(...args, "--dry-run").stdout).toContain("IMPORTED_BASELINE");
    expect(run(...args, "--yes")).toMatchObject({ status: 0 });
    expect(git(project, "diff", "--name-only", "HEAD^", "HEAD")).toBe(
      "afterborn.lock\nafterborn.toml"
    );
    expect(run("plan").stdout).toContain('"changed":false');

    publish("v1.1.0");

    expect(run("update", "--yes").status).toBe(0);
    expect(read(name)).toBe(metadata);
    expect(read("ledger/README")).toBe(
      "custom api True\n\nsettings\nnotes\nv1.1.0\n"
    );
    expect(existsSync(path.join(project, "raw"))).toBeFalsy();
  }
);

test("a Cruft import keeps directory, checkout, skip list and unrelated project content", ({
  world,
}) => {
  const { root, git } = world;

  const { src, project, run, first, write, publish, read } = source(
    world,
    cookiecutter,
    "services/"
  );

  git(root, "init", "-b", "main", project);

  git(src, "branch", "stable");

  const details = {
    template: src,
    commit: first,
    directory: "services",
    skip: ["keep"],
    checkout: "stable",
    context: {
      cookiecutter: {
        app: "Ledger",
        slug: "ledger",
        kind: "frontend",
        enabled: true,
        _template: src,
        _commit: first,
      },
    },
  };

  const name = ".cruft.json";
  const metadata = JSON.stringify(details);
  writeFileSync(path.join(project, name), metadata);
  mkdirSync(path.join(project, "ledger"));
  writeFileSync(
    path.join(project, "ledger/README"),
    "LEDGER frontend True\n\nsettings\nnotes\nv1.0.0\n"
  );
  writeFileSync(path.join(project, "keep"), "mine");
  writeFileSync(path.join(project, "user-only"), "private");
  world.commitAll(project, "project");
  const args = ["adopt", src, "--metadata", name];

  expect(run(...args, "--base", first, "--yes").status).toBe(2);
  expect(run(...args, "--yes")).toMatchObject({ status: 0 });
  expect(read("afterborn.toml")).toContain('subdir = "services"');
  expect(read("afterborn.toml")).toContain('ref = "refs/heads/stable"');

  git(src, "switch", "stable");
  write(`${cookiecutter.root}keep`, "upstream");
  write(`${cookiecutter.root}new`, "{{cookiecutter.kind}}");
  publish("v1.1.0");
  git(src, "switch", "main");

  expect(run("update", "--yes")).toMatchObject({ status: 0 });
  expect(read(name)).toBe(metadata);
  expect(read("keep")).toBe("mine");
  expect(read("new")).toBe("frontend");
  expect(read("user-only")).toBe("private");
  expect(run("check", "--frozen").status).toBe(0);
});

test("the metadata file cannot redirect a fetch or silently supply missing evidence", ({
  world,
}) => {
  const { root, git } = world;
  const project = path.join(root, "application");
  const src = path.join(root, "upstream");
  git(root, "init", "-b", "main", src);
  git(root, "init", "-b", "main", project);
  const name = ".copier-answers.yml";
  writeFileSync(
    path.join(project, name),
    "_src_path: https://example.invalid/private\n_commit: v1.0.0\n"
  );
  world.commitAll(project, "input");

  const run = () =>
    world.cli(
      project,
      "adopt",
      src,
      "--metadata",
      name,
      "--yes",
      "--agent",
      "--offline"
    );

  expect(run().stdout).toContain("METADATA_ORIGIN");

  writeFileSync(
    path.join(project, name),
    `_src_path: ${JSON.stringify(src)}\n`
  );
  git(project, "commit", "-am", "missing commit");

  expect(run().stdout).toContain("INVALID_METADATA");
  expect(existsSync(path.join(project, "afterborn.toml"))).toBeFalsy();
});

test("ownership cannot be detached by editing imported skip lists", ({
  world,
}) => {
  const { init, run, project, read } = source(world, cookiecutter);

  expect(init().status).toBe(0);

  writeFileSync(
    path.join(project, "afterborn.toml"),
    `${read("afterborn.toml")}skip = ["keep"]\n`
  );
  world.git(project, "commit", "-am", "propose change");
  const head = world.git(project, "rev-parse", "HEAD");

  expect(run("update", "--yes").stdout).toContain("IMPORT_SCOPE");
  expect(run("outdated").stdout).toContain("IMPORT_SCOPE");
  expect(world.git(project, "rev-parse", "HEAD")).toBe(head);
  expect(read("keep")).toBe("literal\n");
});

test("a relative source in metadata resolves only from the repository root", ({
  world,
}) => {
  const { root, git, cli } = world;
  const { project } = source(world, copier);
  git(root, "init", "-b", "main", project);
  const sub = path.join(project, "sub");
  mkdirSync(sub);
  writeFileSync(
    path.join(project, "input.yaml"),
    "_commit: v1.0.0\n_src_path: ../../starter\napp: Ledger\n"
  );
  world.commitAll(project, "ambiguous");

  expect(
    cli(
      sub,
      "adopt",
      "../../starter",
      "--metadata",
      "input.yaml",
      "--yes",
      "--agent"
    ).stdout
  ).toContain("METADATA_ORIGIN");
});

test("quoted numeric strings are literal and non-equivalent Unicode mappings fail before mutation", ({
  world,
}) => {
  const { src, project, init, write, publish, read } = source(world, copier);
  write("copier.yaml", `${copier.body}mode: '0644'\ntail: special.pyc\n`);
  write("mode.jinja", "{{ mode }}");
  write("{{ tail }}.jinja", "{% if app %}ignored{% endif %}");
  publish("v1.1.0");

  expect(init("--data", "app=Straße").stdout).toContain("UNSUPPORTED_TEMPLATE");
  expect(existsSync(project)).toBeFalsy();
  expect(init().status).toBe(0);
  expect(read("mode")).toBe("0644");
  expect(read("priority")).toBe("Ledger");
  expect(existsSync(path.join(project, "cache.pyc"))).toBeFalsy();
  expect(existsSync(path.join(src, "cache.pyc.jinja"))).toBeTruthy();
});

const describedProject = (world: World) => {
  const { git } = world;
  const { src, project, write, read, publish, run } = source(world, copier);
  write(
    "{{ _copier_conf.answers_file }}.jinja",
    "{{ _copier_answers | to_nice_yaml }}"
  );
  const described = world.commitAll(src, "between versions");

  const name = ".copier-answers.yml";
  const revision = git(src, "describe", "--tags", "--always");
  const tip = publish("v1.1.0");

  expect(revision).toContain("v1.0.0-1-g");

  const answers = `_src_path: ${JSON.stringify(src)}\n_commit: ${revision}\napp: Ledger\nslug: ledger\nkind: api\nenabled: true\n`;
  mkdirSync(project);
  writeFileSync(path.join(project, name), answers);
  git(project, "init", "-b", "main");
  world.commitAll(project, "generated");

  const adopt = () => run("adopt", src, "--metadata", name, "--yes");

  return {
    src,
    project,
    read,
    run,
    name,
    answers,
    described,
    revision,
    tip,
    adopt,
  };
};

test.for(["untagged", "matching annotated tag"])(
  "Copier answers pin the described commit before a branch advance (%s)",
  (mode, { world }) => {
    const { src, read, run, name, answers, described, revision, tip, adopt } =
      describedProject(world);

    if (mode === "matching annotated tag") {
      world.git(src, "tag", "-a", revision, "-m", "same commit", described);
    }

    expect(adopt().status).toBe(0);
    expect(read(name)).toBe(answers);
    expect(JSON.parse(read("afterborn.lock"))).toMatchObject({
      sources: [{ revision: described }],
    });
    expect(JSON.parse(run("plan").stdout)).toMatchObject({
      result: {
        changed: true,
        revisions: [{ kind: "advance", from: described, to: tip }],
      },
    });
  }
);

test("Copier adoption rejects a later tag that shadows a verified description", ({
  world,
}) => {
  const { src, project, revision, tip, adopt } = describedProject(world);
  world.git(src, "tag", revision, tip);
  const head = world.git(project, "rev-parse", "HEAD");
  const result = adopt();

  expect(result.status).toBe(5);
  expect(result.stdout).toContain("METADATA_REVISION");
  expect(result.stdout).toContain("--base");
  expect(world.git(project, "rev-parse", "HEAD")).toBe(head);
  expect(existsSync(path.join(project, "afterborn.lock"))).toBeFalsy();
  expect(existsSync(path.join(project, "afterborn.toml"))).toBeFalsy();
});

test.for(["v1.0.0", "v1.1.0"])(
  "default Cruft metadata at %s uses the recorded commit and accepts null optional fields",
  (version, { world }) => {
    const { src, project, read, publish, run } = source(world, cookiecutter);
    publish("v1.1.0");
    const commit = world.git(src, "rev-parse", version);
    world.git(world.root, "init", "-b", "main", project);

    const text = JSON.stringify({
      commit,
      template: src,
      checkout: null,
      directory: null,
      skip: null,
      context: {
        cookiecutter: {
          app: "Ledger",
          slug: "ledger",
          kind: "api",
          enabled: true,
          _template: src,
          _commit: commit,
        },
      },
    });

    writeFileSync(path.join(project, ".cruft.json"), text);
    mkdirSync(path.join(project, "ledger"));
    writeFileSync(
      path.join(project, "ledger/README"),
      `LOCAL api True\n\nsettings\nnotes\n${version}\n`
    );
    world.commitAll(project, "import input");
    gitOnly(world);

    expect(run("adopt", src, "--metadata", ".cruft.json", "--yes").status).toBe(
      0
    );
    expect(read("afterborn.lock")).toContain(commit);
    expect(run("update", "--yes").status).toBe(0);
    expect(read("ledger/README")).toBe(
      "LOCAL api True\n\nsettings\nnotes\nv1.1.0\n"
    );
    expect(read(".cruft.json")).toBe(text);
  }
);

test.for(templates)(
  "$name conditions follow typed answers through update without a Python runtime",
  (model, { world }) => {
    const { init, write, src, run, publish, read } = source(world, model);
    const isCopier = model.name === "copier";
    const flag = isCopier ? "enabled" : "cookiecutter.enabled";

    if (isCopier) {
      write(
        model.marker,
        `${copier.body}services:\n  type: yaml\n  default: [one, two]\n`
      );
    }

    const display = isCopier
      ? "{% for item in services %}{{ item | upper }}\n{% endfor %}"
      : "{{ cookiecutter.app | upper }}\n";

    write(
      `${model.root}features${model.suffix}`,
      `{% if not ${flag} %}disabled\n{% else %}${display}{% endif %}done\n`
    );
    publish("v1.1.0");
    gitOnly(world);

    expect(
      world.cli(world.root, "template", "inspect", src, "--agent").stdout
    ).toContain('"native":true');
    expect(init().status).toBe(0);
    expect(read("features")).toBe(
      isCopier ? "ONE\nTWO\ndone\n" : "LEDGER\ndone\n"
    );
    expect(run("update", "--data", "enabled=false", "--yes").status).toBe(0);
    expect(read("features")).toBe("disabled\ndone\n");
    expect(run("check", "--frozen").status).toBe(0);

    const invalid = isCopier ? "services=[true]" : "enabled=[true]";

    expect(run("plan", "--data", invalid).stdout).toContain("INVALID_ANSWER");

    const answer = isCopier ? 'services=["cache","queue"]' : "app=Balance";

    expect(
      run("update", "--data", "enabled=true", "--data", answer, "--yes").status
    ).toBe(0);
    expect(read("features")).toBe(
      isCopier ? "CACHE\nQUEUE\ndone\n" : "BALANCE\ndone\n"
    );
    expect(run("plan").stdout).toContain('"changed":false');
  }
);

test("metadata skips apply to the rendered path even if the metadata filename contains braces", ({
  world,
}) => {
  const { git, root } = world;
  const { src, project, run, write, publish, read } = source(world, copier);
  const name = "{{ app }}.yaml";
  write(`${name}.jinja`, "service: {{ app }}\n");
  write(
    "{{ _copier_conf.answers_file }}.jinja",
    "{{ _copier_answers | to_nice_yaml }}"
  );
  publish("v1.0.1");
  git(root, "init", "-b", "main", project);
  const metadata = `_src_path: ${JSON.stringify(pathToFileURL(src).href)}\n_commit: v1.0.1\napp: Ledger\nslug: ledger\nkind: api\nenabled: true\n`;
  writeFileSync(path.join(project, name), metadata);
  writeFileSync(path.join(project, "Ledger.yaml"), "service: Ledger\n");
  world.commitAll(project, "generated service");

  expect(run("adopt", src, "--metadata", name, "--yes").status).toBe(0);
  expect(read("afterborn.lock")).toContain("Ledger.yaml");

  write(`${name}.jinja`, "service: {{ app }}\nversion: 2\n");
  world.commitAll(src, "update service settings");

  expect(run("update", "--yes").status).toBe(0);
  expect(read("Ledger.yaml")).toBe("service: Ledger\nversion: 2\n");
  expect(read(name)).toBe(metadata);
  expect(run("check", "--frozen").status).toBe(0);
});

test("inspection identifies forward and unknown references without printing defaults", ({
  world,
}) => {
  const { git, root, cli } = world;
  const dir = path.join(root, "starter");
  git(root, "init", "-b", "main", dir);
  writeFileSync(
    path.join(dir, "copier.yml"),
    'slug: "NEVER-ECHO {{ first }}"\nowner: "NEVER-ECHO {{ second }}"\nfirst: later\n'
  );
  writeFileSync(path.join(dir, "readme"), "literal");
  world.commitAll(dir, "invalid defaults");
  const report = cli(root, "template", "inspect", dir, "--agent");

  expect(report.status).toBe(0);
  expect(report.stdout).toContain(
    "copier.yml (question configuration slug, unknown Jinja variable)"
  );
  expect(report.stdout).toContain(
    "copier.yml (question configuration owner, unknown Jinja variable)"
  );

  const result = cli(root, "init", dir, "product", "--yes", "--agent");

  expect(result.stdout).toContain("UNSUPPORTED_TEMPLATE");

  expectPrivate(report, result);
});
