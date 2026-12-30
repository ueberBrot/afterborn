import {
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect } from "vite-plus/test";

import { parseReply } from "../support/protocol.ts";
import { recipe, test } from "../support/world.ts";
import type { World } from "../support/world.ts";

const template = "afterborn.template.toml";

const questions = `format = 1
name = "Backend service"
[questions.title]
type = "string"
default = "{{ name|upper }}"
[questions.name]
type = "string"
description = "Project name"
pattern = "^[a-z][a-z0-9-]{1,47}$"
[questions.metrics]
type = "boolean"
default = true
[questions.port]
when = "metrics"
type = "integer"
min = 1024
max = 65535
default = 8080
[questions.ratio]
type = "number"
default = 1.25
[questions.language]
type = "choice"
choices = [{label="Blood",value="blood"},{label="Rust",value="rust"}]
default = "blood"
[questions.formats]
type = "multi-choice"
choices = ["json","csv"]
default = ["json"]
[questions.tags]
type = "list"
default = ["one","two"]
[questions.owner]
type = "object"
default = { name = "Équipe" }
[questions.token]
type = "string"
secret = true
[[include]]
paths = ["metrics/**"]
when = "metrics"
[[tests]]
name = "without metrics"
data = { name="orders",metrics=false }
expect = { "title"="ORDERS", "service"="name=orders\\nowner=Équipe\\ntags=one,two,\\nversion=1\\n" }
absent = ["metrics/status"]
[[tests]]
name = "missing name"
error = "MISSING_ANSWER"
`;

const body = (version: number) => `name={{ name }}
owner={{ owner.name }}
tags={% for tag in tags %}{{ tag }},{% endfor %}
version=${version}
`;

const starter = (world: World) => {
  const { root, git } = world;
  const src = path.join(root, "upstream");
  const dst = path.join(root, "project");
  git(root, "init", "-b", "main", src);

  const write = (file: string, data: string) => {
    const dest = path.join(src, file);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  };

  const publish = (message: string) => world.commitAll(src, message);

  const read = (name: string) => readFileSync(path.join(dst, name), "utf-8");

  return { src, dst, write, publish, read };
};

test("native author cases and typed input flow through a saved update without rerunning prompts", ({
  world,
}) => {
  const { cli, git, root } = world;
  const { src, dst, write, read, publish } = starter(world);
  write(template, questions);
  write("title.ab", "{{ title }}");
  write("service.ab", body(1));
  write("metrics/status.ab", "port={{ port }}\r\n");
  write("config.ab", "{{ formats|json }} {{ ratio }} {{ language }}");
  write("{{ name }}/README.md.ab", "Hello {{ name }}");
  write("literal.txt", "{{ leave_me }}\r\n");
  write("{{ name }}/data", "renamed\nwithout\ncontent\nchanges\n");
  symlinkSync("service", path.join(src, "alias"));
  writeFileSync(path.join(src, "asset"), Buffer.from([0, 65, 129]));
  publish("native starter");
  const info = cli(root, "template", "inspect", src, "--agent");

  expect(info).toMatchObject({ status: 0 });
  expect(info.stdout).toContain("Backend service");

  const cases = cli(root, "template", "test", src, "--json");

  expect(cases).toMatchObject({ status: 0 });
  expect(parseReply(cases.stdout, cases.status, "template")).toHaveProperty(
    "result.passed",
    ["without metrics", "missing name"]
  );

  const data = path.join(root, "answers.json");
  writeFileSync(
    data,
    JSON.stringify({
      name: "discard",
      formats: ["csv", "json"],
      ratio: 3.25,
      language: "rust",
    })
  );

  const init = (...args: string[]) =>
    cli(
      root,
      "init",
      src,
      dst,
      "--data-file",
      data,
      "--data",
      "name=orders",
      "--json",
      ...args
    );

  expect(init("--dry-run").status).toBe(0);
  expect(existsSync(dst)).toBeFalsy();

  const result = init("--yes");

  expect(result).toMatchObject({ status: 0 });
  expect(read("service")).toBe(
    "name=orders\nowner=Équipe\ntags=one,two,\nversion=1\n"
  );
  expect(read("title")).toBe("ORDERS");
  expect(read("config")).toBe('["csv","json"] 3.25 rust');
  expect(read("metrics/status")).toBe("port=8080\r\n");
  expect(read("literal.txt")).toBe("{{ leave_me }}\r\n");
  expect(readlinkSync(path.join(dst, "alias"))).toBe("service");
  expect(readFileSync(path.join(dst, "asset"))).toStrictEqual(
    Buffer.from([0, 65, 129])
  );
  expect(read("orders/README.md")).toBe("Hello orders");
  expect(read("afterborn.lock")).not.toContain("token");
  expect(existsSync(path.join(dst, template))).toBeFalsy();
  expect(cli(dst, "check", "--frozen").status).toBe(0);

  writeFileSync(
    path.join(dst, "orders/data"),
    "local\nwithout\ncontent\nchanges\n"
  );
  git(dst, "commit", "-am", "edit in generated path");
  const plan = path.join(root, "plan.json");

  const review = cli(
    dst,
    "plan",
    "--data",
    "app.name=items",
    "--data",
    "metrics=false",
    "--save",
    plan,
    "--agent"
  );

  expect(review).toMatchObject({ status: 0 });
  expect(review.stdout).toContain("items/README.md");
  expect(read("orders/README.md")).toBe("Hello orders");
  expect(
    cli(dst, "update", "--plan", plan, "--data", "name=changed").status
  ).toBe(2);
  expect(cli(dst, "update", "--plan", plan, "--agent").status).toBe(0);
  expect(read("items/data")).toBe("local\nwithout\ncontent\nchanges\n");
  expect(existsSync(path.join(dst, "metrics/status"))).toBeFalsy();
  expect(read("afterborn.lock")).not.toContain('"port"');
  expect(cli(dst, "update", "--yes", "--json").stdout).toContain(
    '"changed":false'
  );

  const accepted = read("afterborn.lock");
  write(template, `${questions}\n[questions.region]\ntype="string"\n`);
  write("service.ab", body(2));
  publish("ask for region");
  const missing = cli(dst, "update", "--yes", "--agent");

  expect(missing.status).toBe(2);
  expect(missing.stdout).toContain("MISSING_ANSWER");
  expect(missing.stdout).toContain("app.region");
  expect(read("afterborn.lock")).toBe(accepted);

  const toml = path.join(root, "answers.toml");
  writeFileSync(toml, 'region="eu"\n');

  expect(cli(dst, "update", "--data-file", toml, "--yes").status).toBe(0);
  expect(read("service")).toContain("version=2");
});

test.for([
  ["name=No Spaces", "INVALID_ANSWER"],
  ["port=90", "INVALID_ANSWER"],
  ["metrics=1", "INVALID_ANSWER"],
  ["ratio=anything", "INVALID_ANSWER"],
  ["language=none", "INVALID_ANSWER"],
  ['formats=["json","json"]', "INVALID_ANSWER"],
  ["tags=no", "INVALID_ANSWER"],
  ["owner=scalar", "INVALID_ANSWER"],
  ["token=private-sentinel", "HIDDEN_ANSWER"],
  ["unknown=private-sentinel", "INVALID_ANSWER"],
] as const)(
  "rejects invalid typed data and omits the private sentinel for %s",
  ([data, code], { world }) => {
    const { src, dst, write, publish } = starter(world);
    write(template, questions);
    publish("questions");
    const args = data.startsWith("name=") ? [] : ["--data", "name=orders"];

    const response = world.cli(
      world.root,
      "init",
      src,
      dst,
      "--yes",
      "--agent",
      ...args,
      "--data",
      data
    );

    expect(response.stdout).toContain(code);
    expect(JSON.stringify(response)).not.toContain("private-sentinel");
    expect(existsSync(dst)).toBeFalsy();
  }
);

test.for([
  [
    '[questions.a]\ndefault="{{ b }}"\n[questions.b]\ndefault="{{ a }}"',
    "file.ab",
    "ok",
    "ANSWER_CYCLE",
  ],
  ['[questions.a]\ndefault="{{ missing }}"', "file.ab", "ok", "INVALID_ANSWER"],
  ["[questions.a]\nsecret=true", "file.ab", "{{ a }}", "HIDDEN_ANSWER"],
  ['[questions.a]\ndefault="../outside"', "{{ a }}.ab", "ok", "UNSAFE_PATH"],
  [
    '[questions.a]\nrequired=false\ndefault=""',
    "{{ a }}.ab",
    "ok",
    "UNSAFE_PATH",
  ],
  ['[questions.a]\ndefault="name"', "{{ a }}.ab", "\0", "BINARY_TEMPLATE"],
  ["", "literal.ab", "{{ missing }}", "UNKNOWN_VARIABLE"],
] as const)(
  "a faulty native template cannot publish output in case %#",
  ([declarations, file, content, code], { world }) => {
    const { src, dst, write, publish } = starter(world);
    write(template, `format=1\n${declarations}\n`);
    write(file, content);
    publish("invalid");
    const result = world.cli(world.root, "init", src, dst, "--yes", "--json");

    expect(result.stdout).toContain(code);
    expect(existsSync(dst)).toBeFalsy();
  }
);

test("first-use marker ambiguity needs an explicit choice and the chosen plain renderer stays pinned", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli } = world;
  write(template, "format=1\n");
  write("cookiecutter.json", "{}");
  write("data.ab", "{{ literal }}");
  publish("several markers");

  expect(cli(root, "init", src, dst, "--yes").stderr).toContain(
    "AMBIGUOUS_RENDERER"
  );
  expect(
    cli(root, "init", src, dst, "--renderer", "plain", "--yes").status
  ).toBe(0);

  write("copier.yml", "field: true\n");
  publish("extra marker");

  expect(cli(dst, "update", "--yes").status).toBe(0);
  expect(read("data.ab")).toBe("{{ literal }}");
});

test("an external recipe keeps its accepted version during fresh clone recovery and reports unmatched rules", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, git, cli } = world;
  const recipeFile = path.join(root, "service.toml");
  writeFileSync(recipeFile, recipe);
  write("service.conf", "name=example-service\n\nkeep\n\nversion=1\n");
  write("src/example-service/index", "main");
  write(".env", "excluded");
  write("docs/internal/runbook", "excluded");
  write(".gitlab-ci.yml", "excluded");
  write("metrics/active", "yes");
  const before = publish("a normal repository");

  const result = cli(
    root,
    "init",
    src,
    dst,
    "--yes",
    "--recipe",
    recipeFile,
    "--data",
    "service_name=orders",
    "--data",
    "include_metrics=false",
    "--json"
  );

  expect(result).toMatchObject({ status: 0 });
  expect(read("service.conf")).toBe("name=orders\n\nkeep\n\nversion=1\n");
  expect(read("src/orders/index")).toBe("main");
  expect(read("recipes/service.toml")).toBe(recipe);

  for (const file of [
    ".env",
    "docs/internal/runbook",
    ".gitlab-ci.yml",
    "metrics/active",
  ]) {
    expect(existsSync(path.join(dst, file))).toBeFalsy();
  }

  const trace = cli(dst, "explain", "src/orders/index", "--agent");

  expect(trace.stdout).toContain('"origin":"src/example-service/index"');
  expect(trace.stdout).toContain('"rules":[6]');
  expect(cli(dst, "explain", "service.conf").stdout).toContain("replace");
  expect(git(src, "rev-parse", "HEAD")).toBe(before);
  expect(git(src, "status", "--porcelain")).toBe("");

  writeFileSync(
    path.join(dst, "service.conf"),
    "name=orders\n\nkeep\n\nversion=custom\n"
  );
  git(dst, "commit", "-am", "local version");
  write("service.conf", "name=example-service\n\nkeep changed\n\nversion=1\n");
  const second = publish("changed pristine input");

  expect(cli(dst, "update", "--yes")).toMatchObject({ status: 0 });

  const other = path.join(root, "copy");
  git(root, "clone", "--no-local", dst, other);

  const missing = world
    .run(
      other,
      "git",
      ["hash-object", "--stdin"],
      "name=orders\n\nkeep changed\n\nversion=1\n"
    )
    .stdout.trim();

  expect(world.run(other, "git", ["cat-file", "-e", missing]).status).not.toBe(
    0
  );

  const recipeInCopy = path.join(other, "recipes/service.toml");

  const replacement = recipe
    .replace("{{ service_name }}", "{{ service_name }}-api")
    .replace('".env"', '".env","unused/**"');

  writeFileSync(recipeInCopy, replacement);

  expect(cli(other, "check", "--frozen").status).not.toBe(0);

  git(other, "commit", "-am", "change only the recipe");

  expect(cli(other, "check", "--frozen").status).toBe(3);

  const freshness = cli(other, "outdated", "--fail-on-update", "--agent");

  expect(freshness).toMatchObject({ status: 3 });
  expect(freshness.stdout).toContain('"kind":"recipe"');

  const plan = cli(other, "plan", "--json");

  expect(plan).toMatchObject({ status: 0 });
  expect(plan.stdout).toContain("RULE_NO_MATCH");
  expect(cli(other, "update", "--yes", "--json")).toMatchObject({ status: 0 });
  expect(readFileSync(path.join(other, "service.conf"), "utf-8")).toBe(
    "name=orders-api\n\nkeep changed\n\nversion=custom\n"
  );
  expect(cli(other, "check", "--frozen").status).toBe(0);
  expect(cli(other, "update", "--yes", "--json").stdout).toContain(
    '"changed":false'
  );
  expect(git(src, "rev-parse", "HEAD")).toBe(second);
});

test("a recipe can rename a directory to its expanded original name", ({
  world,
}) => {
  const { root, cli } = world;
  const { src, dst, write, publish, read } = starter(world);
  write("src/example-service/index", "main");
  publish("upstream service");
  writeFileSync(path.join(root, "service.toml"), recipe);

  expect(
    cli(
      root,
      "init",
      src,
      dst,
      "--recipe",
      "service.toml",
      "--data",
      "service_name=example-service",
      "--yes"
    )
  ).toMatchObject({ status: 0 });
  expect(read("src/example-service/index")).toBe("main");
  expect(cli(dst, "plan", "--json").stdout).toContain('"changed":false');
});

test("template case errors identify their case and cannot pass on an unexpected mismatch", ({
  world,
}) => {
  const { root, cli } = world;
  const { src, write, publish } = starter(world);
  write(
    template,
    'format=1\n[[tests]]\nname="content"\nexpect={file="original"}'
  );
  write("file.ab", "different");
  publish("wrong expectations");
  const result = cli(root, "template", "test", src, "--json");

  expect(result.status).toBe(2);
  expect(result.stdout).toContain("TEMPLATE_TEST_FAILED");
  expect(result.stdout).toContain("content");

  write(
    template,
    'format=1\n[questions.name]\n[[tests]]\nname="wrong fault"\nerror="INVALID_ANSWER"\n'
  );
  publish("expect the wrong error for a missing answer");
  const wrong = cli(root, "template", "test", src, "--json");

  expect(wrong.status).toBe(2);
  expect(wrong.stdout).toContain("TEMPLATE_TEST_FAILED");
  expect(wrong.stdout).toContain("wrong fault");
});

test.for([
  ['"other.name"="x"', 'error="MISSING_ANSWER"'],
  ['name="x","app.name"="y"', 'expect={file="x"}'],
  ['"app.name.extra"="x"', 'error="INVALID_ANSWER"'],
] as const)(
  "case data must use unique keys for the selected source in case %#",
  ([data, expectation], { world }) => {
    const { src, write, publish } = starter(world);
    write(
      template,
      `format=1
[questions.name]
[[tests]]
name="bad data"
data={${data}}
${expectation}
`
    );
    write("file.ab", "{{ name }}");
    publish("invalid case data");
    const result = world.cli(world.root, "template", "test", src, "--json");

    expect(result.status).toBe(2);
    expect(result.stdout).toContain("INVALID_ANSWER");
  }
);

test("author cases validate rendered preparation files without running tasks", ({
  world,
}) => {
  const { src, write, publish } = starter(world);
  write(
    template,
    `format=1
[questions.enabled]
type="boolean"
default=true
[questions.collision]
type="boolean"
default=false
[[include]]
paths=["input.ab"]
when="enabled"
[[include]]
paths=["output"]
when="collision"
[[tasks]]
id="prepare"
phase="prepare"
input="input"
output="output"
script="error('must not run')"
[[tasks]]
id="report"
phase="post"
input="missing"
output="report"
script="error('must not run')"
[[tests]]
name="valid"
expect={input="ready"}
absent=["output"]
[[tests]]
name="excluded input"
data={"app.enabled"=false}
error="INVALID_TASK"
[[tests]]
name="existing output"
data={collision=true}
error="TASK_COLLISION"
`
  );
  write("input.ab", "ready");
  write("output", "existing");
  publish("preparation checks");
  const result = world.cli(world.root, "template", "test", src, "--json");

  expect(result).toMatchObject({ status: 0 });
  expect(parseReply(result.stdout, result.status, "template")).toHaveProperty(
    "result.passed",
    ["valid", "excluded input", "existing output"]
  );
});

test.for([
  [
    '[[rename]]\nfrom="a"\nto="b"\n[[rename]]\nfrom="b"\nto="a"',
    "AMBIGUOUS_RENAME",
  ],
  ['[[rename]]\nfrom="a"\nto="a/child"', "AMBIGUOUS_RENAME"],
  [
    '[[rename]]\nfrom="a"\nto="a"\n[[rename]]\nfrom="a/child"\nto="c"',
    "AMBIGUOUS_RENAME",
  ],
  ['[[rename]]\nfrom="a"\nto="afterborn.toml"', "CONTROL_COLLISION"],
  ['[[rename]]\nfrom="a"\nto="b"', "OVERLAPPING_PATH"],
  ['[[replace]]\npaths=["a"]\nliteral="s"\nvalue="new"', "BINARY_TEMPLATE"],
] as const)(
  "rejects invalid recipe %# before creating the project",
  ([rules, code], { world }) => {
    const { src, dst, write, publish } = starter(world);
    const { root, cli } = world;
    write("a", "s\0");
    write("b", "data");
    publish("untouched");
    writeFileSync(path.join(root, "test.toml"), `format=1\n${rules}\n`);

    const result = cli(
      root,
      "init",
      src,
      dst,
      "--recipe",
      "test.toml",
      "--yes",
      "--agent"
    );

    expect(result.stdout).toContain(code);
    expect(existsSync(dst)).toBeFalsy();
  }
);

test("a renderer switch requires a reviewed plan and cannot delete the new recipe", ({
  world,
}) => {
  const { cli, root, git } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, "format=1\n");
  write("data.ab", "example");
  write("recipes/seed.toml", 'format=1\nexclude=["recipes/**"]\n');
  publish("native");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  const config = read("afterborn.toml");

  const change = (renderer: string) => {
    writeFileSync(
      path.join(dst, "afterborn.toml"),
      config.replace('"native"', renderer)
    );
    git(dst, "commit", "-am", "change renderer");
  };

  change('"recipe"\nrecipe="recipes/seed.toml"');

  expect(cli(dst, "plan", "--agent").stdout).toContain("OVERLAPPING_PATH");
  expect(read("recipes/seed.toml")).toContain("format=1");

  change('"plain"');

  expect(cli(dst, "update", "--yes", "--agent").stdout).toContain(
    "REVISION_REVIEW"
  );
  expect(read("data")).toBe("example");
  expect(
    cli(dst, "plan", "--save", "../renderer.json", "--agent").stdout
  ).toContain('"kind":"renderer"');
  expect(
    cli(dst, "update", "--plan", "../renderer.json", "--agent")
  ).toMatchObject({ status: 0 });
  expect(read("data.ab")).toBe("example");
});

test.for(["{{ other }}", "{% if missing %}", "{{ missing }}"])(
  "native replacements and renames keep %s literal across rule boundaries",
  (value, { world }) => {
    const { cli, root } = world;
    const { src, dst, write, publish, read } = starter(world);
    write(
      template,
      `format=1
[questions.value]
[questions.other]
default="actual"
[questions.brace]
default="{"
[[replace]]
paths=["**"]
literal="VALUE"
value="{{ value }}"
[[replace]]
paths=["**"]
literal="OPEN"
value="{{ brace }}"
[[rename]]
from="src"
to="out/{{ value }}"
`
    );
    write(
      "src/{{ other }}.ab",
      '{% if other == "actual" %}VALUE|{{ value }}|{{ other }}|OPEN{ other }}|{OPEN other }}{% endif %}'
    );
    write("plain", "VALUE");
    publish("literal answers");

    const result = cli(
      root,
      "init",
      src,
      dst,
      "--data",
      `value=${value}`,
      "--yes",
      "--json"
    );

    expect(result).toMatchObject({ status: 0 });
    expect(read(`out/${value}/actual`)).toBe(
      `${value}|${value}|actual|{{ other }}|{{ other }}`
    );
    expect(read("plain")).toBe(value);
    expect(cli(dst, "plan", "--json").stdout).toContain('"changed":false');
  }
);

test("native rules preserve authored expressions, escapes and empty answer boundaries", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  write(
    template,
    `format=1
[questions.name]
default="orders"
[questions.empty]
required=false
default=""
[questions.names]
type="list"
default=["first"]
[[replace]]
paths=["**"]
literal="VALUE"
value="{{ name }}"
[[replace]]
paths=["**"]
literal="EMPTY"
value="{{ empty }}"
[[replace]]
paths=["**"]
literal="KEY"
value="name"
[[replace]]
paths=["**"]
literal="BRANCH"
value='{% if name == "legacy" %}empty{% else %}name{% endif %}'
[[replace]]
paths=["**"]
literal="LOOP"
value="{% for item in names %}name{% endfor %}"
[[replace]]
paths=["**"]
literal="ESC"
value='\\{{ name }}'
[[replace]]
paths=["**"]
literal="MIX"
value="name }}:{{ name }}"
`
  );
  write(
    "service.ab",
    '{{ KEY }}|{% if KEY == "orders" %}yes{% endif %}|\\{{ VALUE }}|ESC|{EMPTY{ KEY }}|EMPTY{{ KEY }}|{{ MIX|{{ BRANCH }}|{{ LOOP }}'
  );
  publish("static and dynamic replacements");

  expect(world.cli(world.root, "init", src, dst, "--yes").status).toBe(0);
  expect(read("service")).toBe(
    "orders|yes|{{ orders }}|{{ name }}|{{ name }}|orders|orders:orders|orders|orders"
  );
});

test.for([
  "title={{ service }}",
  '{% if name == "service" %}yes{% endif %}',
  "{{ selected }}",
])(
  "an answer inserted inside %s cannot become template syntax",
  (bodyText, { world }) => {
    const { src, dst, write, publish } = starter(world);
    write(
      template,
      `format=1
[questions.service]
default="name"
[questions.name]
default="name"
[[replace]]
paths=["**"]
literal="service"
value="{{ service }}"
[[replace]]
paths=["**"]
literal="selected"
value='{% if name == "name" %}{{ service }}{% endif %}'
`
    );
    write("file.ab", bodyText);
    publish("answer crossing an expression");

    const result = world.cli(world.root, "init", src, dst, "--yes", "--json");

    expect(result.status).toBe(2);
    expect(result.stdout).toContain("INVALID_TEMPLATE");
    expect(result.stdout).toContain("inside a template expression");
    expect(existsSync(dst)).toBeFalsy();
  }
);

test("a fresh checkout can recover an older doubly expanded baseline without moving a local edit", ({
  world,
}) => {
  const { root, cli, git } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(
    template,
    `format=1
[questions.value]
[questions.other]
default="orders"
[[replace]]
paths=["service.ab"]
literal="VALUE"
value="{{ value }}"
[[rename]]
from="service.ab"
to="{{ value }}.ab"
`
  );
  write("service.ab", "name=VALUE");
  const initial = publish("rule outputs");

  expect(
    cli(root, "init", src, dst, "--data", "value=orders", "--yes").status
  ).toBe(0);

  const checkout = path.join(root, "checkout");
  git(root, "init", "-b", "main", checkout);

  const legacy = read("afterborn.lock").replace(
    '"value": "orders"',
    '"value": "{{ other }}"'
  );

  writeFileSync(path.join(checkout, "afterborn.toml"), read("afterborn.toml"));
  writeFileSync(path.join(checkout, "afterborn.lock"), legacy);
  writeFileSync(path.join(checkout, "orders"), "name=custom");
  world.commitAll(checkout, "legacy lock with a local edit");

  expect(legacy).toContain("{{ other }}");
  expect(cli(checkout, "check", "--frozen", "--json").status).toBe(0);
  expect(cli(checkout, "plan", "--json").stdout).toContain('"changed":false');
  expect(readFileSync(path.join(checkout, "orders"), "utf-8")).toBe(
    "name=custom"
  );

  writeFileSync(
    path.join(dst, "afterborn.toml"),
    read("afterborn.toml").replace("refs/heads/main", "main")
  );
  world.commitAll(dst, "use a short branch name");

  expect(cli(dst, "update", "--yes").status).toBe(0);
  expect(read("afterborn.lock")).toContain('"selector": "main"');

  write("service.ab", 'name={% if other == "VALUE" %}orders{% endif %}');
  const revision = publish("legacy replacement inside a condition");
  const second = path.join(root, "second");
  git(root, "init", "-b", "main", second);
  writeFileSync(path.join(second, "afterborn.toml"), read("afterborn.toml"));
  writeFileSync(
    path.join(second, "afterborn.lock"),
    read("afterborn.lock").replace(initial, revision)
  );
  writeFileSync(path.join(second, "orders"), "name=custom");
  world.commitAll(second, "old conditional expansion with a local edit");

  expect(cli(second, "check", "--frozen", "--json").status).toBe(0);
  expect(cli(second, "plan", "--json").stdout).toContain('"changed":false');
  expect(cli(second, "plan", "--data", "value=new", "--json").stdout).toContain(
    "INVALID_TEMPLATE"
  );
  expect(readFileSync(path.join(second, "orders"), "utf-8")).toBe(
    "name=custom"
  );
});

test("conditions compare the complete JSON operand even when it contains another operator", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  write(
    template,
    `format=1
[questions.name]
default="a != b"
[questions.message]
when='name != "x == y"'
default="visible"
`
  );
  write(
    "file.ab",
    '{% if name == "a != b" %}{{ message }}{% endif %}{% if name != "x == y" %}!{% endif %}'
  );
  publish("literal operators");

  expect(
    world.cli(world.root, "init", src, dst, "--yes", "--json")
  ).toMatchObject({ status: 0 });
  expect(read("file")).toBe("visible!");
});

test("a condition cannot read a disabled question later in the chain", ({
  world,
}) => {
  const { src, dst, write, publish } = starter(world);
  write(
    template,
    `format=1
[questions.metrics]
type="boolean"
default=false
[questions.public]
type="boolean"
when="metrics"
default=true
[questions.port]
when="public"
`
  );
  publish("disabled dependency");
  const result = world.cli(world.root, "init", src, dst, "--yes", "--json");

  expect(result.stdout).toContain("HIDDEN_ANSWER");
  expect(result.stdout).toContain("later conditions");
  expect(result.stdout).toContain("ordered include rules");
});

test("a disabled question may be referenced by changes to disabled files", ({
  world,
}) => {
  const { src, dst, write, publish } = starter(world);
  const { cli, root } = world;
  write(
    template,
    `format=1
[questions.metrics]
type="boolean"
default=false
[questions.port]
type="integer"
when="metrics"
[[include]]
paths=["metrics/**"]
when="metrics"
[[replace]]
paths=["metrics/config"]
literal="old"
value="{{ port }}"
[[rename]]
from="metrics/config"
to="metrics/{{ port }}"
`
  );
  write("metrics/config", "old");
  publish("guarded");

  expect(cli(root, "init", src, dst, "--yes", "--agent")).toMatchObject({
    status: 0,
  });
  expect(existsSync(path.join(dst, "metrics"))).toBeFalsy();
});

test("a swap of two equal templates never silently reassigns a local edit", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { git, cli, root } = world;
  write(
    template,
    'format=1\n[questions.left]\ndefault="x"\n[questions.right]\ndefault="y"\n'
  );
  write("{{ left }}.ab", "same\n");
  write("{{ right }}.ab", "same\n");
  publish("two identical inputs");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  writeFileSync(path.join(dst, "x"), "my change\n");
  git(dst, "commit", "-am", "local x");

  const update = cli(
    dst,
    "update",
    "--data",
    "left=y",
    "--data",
    "right=x",
    "--yes",
    "--agent"
  );

  expect(update.stdout).toContain("AMBIGUOUS_MOVE");
  expect(read("x")).toBe("my change\n");
});

test("deep or imprecise answers cannot create a lock that clients cannot open", ({
  world,
}) => {
  const { src, dst, write, publish } = starter(world);
  const { cli, root } = world;
  write(
    template,
    'format=1\n[questions.levels]\ntype="list"\ndefault=[]\n[questions.count]\ntype="integer"\ndefault=1\n'
  );
  publish("limits");

  for (const value of [
    "count=9007199254740993",
    `levels=${"[".repeat(125)}1${"]".repeat(125)}`,
    'levels=[{"inner":-9007199254740993}]',
  ]) {
    const step = cli(
      root,
      "init",
      src,
      dst,
      "--data",
      value,
      "--yes",
      "--json"
    );

    expect(step.stdout).toContain("INVALID_ANSWER");
    expect(existsSync(dst)).toBeFalsy();
  }
});

test("template cases and init agree on imported recipe destinations", ({
  world,
}) => {
  const { src, dst, write, publish } = starter(world);
  const { cli, root } = world;
  write("recipes/self.toml", "managed");
  publish("collision");
  writeFileSync(
    path.join(root, "self.toml"),
    'format=1\n[[tests]]\nname="initial"\nexpect={"recipes/self.toml"="managed"}\n'
  );
  const args = ["--recipe", "self.toml", "--agent"];

  expect(cli(root, "template", "test", src, ...args).stdout).toContain(
    "TEMPLATE_TEST_FAILED"
  );
  expect(cli(root, "init", src, dst, ...args, "--dry-run").stdout).toContain(
    "OVERLAPPING_PATH"
  );

  writeFileSync(path.join(root, "other.toml"), "format=1\n");

  const dry = cli(
    root,
    "init",
    src,
    dst,
    "--recipe",
    "other.toml",
    "--dry-run",
    "--agent"
  );

  expect(dry.stdout).toContain(
    '"controls":["afterborn.toml","afterborn.lock","recipes/other.toml"]'
  );
});

test("recipe cases reserve pending preparation outputs but ignore post-task destinations", ({
  world,
}) => {
  const { src, dst, write, publish } = starter(world);
  const { root, cli } = world;
  write("service", "orders");
  publish("recipe inputs");
  const recipePath = path.join(root, "self.toml");
  const args = ["--recipe", "self.toml", "--agent"];

  const writeRecipe = (
    phase: "prepare" | "post",
    assertion = 'expect={service="orders"}'
  ) => {
    writeFileSync(
      recipePath,
      `format=1
[[tasks]]
id="summary"
phase="${phase}"
input="service"
output="recipes"
script="return input"
[[tests]]
name="initial"
${assertion}
`
    );
  };

  writeRecipe("prepare");
  const run = () => cli(root, "template", "test", src, ...args);

  expect(run().stdout).toContain("TEMPLATE_TEST_FAILED");
  expect(cli(root, "init", src, dst, ...args, "--dry-run").stdout).toContain(
    "OVERLAPPING_PATH"
  );

  writeRecipe("prepare", 'error="OVERLAPPING_PATH"');

  expect(run().status).toBe(0);

  writeRecipe("post");

  expect(run().status).toBe(0);
  expect(cli(root, "init", src, dst, ...args, "--dry-run").status).toBe(0);
  expect(existsSync(dst)).toBeFalsy();
});

const upgrade = `format = 1
version = "3.0.0"
[questions.service]
type = "string"

[[migrations]]
at = "3.0.0"
id = "final"
kind = "rename-answer"
from = "title"
to = "service"

[[migrations]]
at = "2.0.0"
id = "first"
kind = "rename-answer"
from = "name"
to = "title"

[[migrations]]
at = "2.0.0"
id = "move"
kind = "rename-path"
from = "old"
to = "new"
`;

test("a reviewed migration crosses skipped versions once and keeps a local edit on a renamed file", ({
  world,
}) => {
  const { cli, git, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(
    template,
    'format=1\nversion="1.0.0"\n[questions.name]\ntype="string"\n'
  );
  write("old.ab", "service={{ name }}\ntwo\nthree\nfour\n");
  publish("first");

  expect(
    cli(root, "init", src, dst, "--data", "name=shop", "--yes", "--agent")
  ).toMatchObject({ status: 0 });

  writeFileSync(path.join(dst, "old"), `${read("old")}my local setting\n`);
  git(dst, "commit", "-am", "local setting");
  write(template, upgrade);
  write("old.ab", "service={{ service }}\ntwo\nthree\nfour\n");
  publish("third");
  const inspect = cli(root, "template", "inspect", src, "--agent");
  const before = git(dst, "rev-parse", "HEAD");
  const preview = cli(dst, "plan", "--agent", "--save", "../review");
  const reply = parseReply(preview.stdout, preview.status, "plan");

  if (reply.command !== "plan" || reply.status !== "ok") {
    throw new Error(preview.stdout);
  }

  expect(inspect.stdout).toContain("rename-answer");
  expect(cli(root, "template", "inspect", src).stdout).toContain("final");

  const outdated = cli(dst, "outdated", "--agent");

  expect(outdated.stdout).toContain('"review":true');
  expect(outdated.stdout).toContain('"id":"final"');
  expect(cli(dst, "outdated").stdout).toContain("review required");
  expect(cli(dst, "outdated").stdout).toContain("final  rename-answer");
  expect(
    reply.result.revisions[0]?.migrations?.map((item) => item.id)
  ).toStrictEqual(["first", "move", "final"]);
  expect(reply.result.revisions[0]?.review).toBeTruthy();
  expect(cli(dst, "update", "--yes", "--json").stdout).toContain(
    "REVISION_REVIEW"
  );
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(cli(dst, "update", "--plan", "../review", "--json")).toMatchObject({
    status: 0,
  });
  expect(read("new")).toBe(
    "service=shop\ntwo\nthree\nfour\nmy local setting\n"
  );
  expect(existsSync(path.join(dst, "old"))).toBeFalsy();
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');
  expect(cli(dst, "check", "--frozen", "--agent").status).toBe(0);

  write(template, upgrade.replace('id = "first"', 'id = "altered"'));
  publish("rewrite a migration");

  expect(cli(dst, "plan", "--agent").stdout).toContain("MIGRATION_HISTORY");

  write(
    template,
    'format=1\nversion="1.0.0"\n[questions.name]\ntype="string"\n'
  );
  publish("reverse");

  expect(cli(dst, "plan", "--agent").stdout).toContain("REVERSE_MIGRATION");
});

test("a skipped migration names the missing destination and preserves the saved answer", ({
  world,
}) => {
  const { cli, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, 'format=1\nversion="1.0.0"\n[questions.name]\n');
  write("file", "unchanged");
  publish("before rename");

  expect(
    cli(root, "init", src, dst, "--data", "name=shop", "--yes").status
  ).toBe(0);

  const accepted = read("afterborn.lock");
  write(
    template,
    `format=1
version="3.0.0"
[[migrations]]
at="2.0.0"
id="first"
kind="rename-answer"
from="name"
to="title"
`
  );
  publish("removed renamed question");
  const result = cli(dst, "update", "--yes", "--json");

  expect(result.status).toBe(2);
  expect(result.stdout).toContain("INVALID_MIGRATION");
  expect(result.stdout).toContain("title");
  expect(result.stdout).toContain("Update to 2.0.0 first");
  expect(read("afterborn.lock")).toBe(accepted);

  write(
    template,
    `format=1
version="3.0.0"
[[migrations]]
at="2.0.0"
id="unused"
kind="rename-answer"
from="legacy"
to="title"
[[migrations]]
at="3.0.0"
id="applied"
kind="rename-answer"
from="name"
to="title"
`
  );
  publish("two possible sources for title");
  const latest = cli(dst, "update", "--yes", "--json");

  expect(latest.status).toBe(2);
  expect(latest.stdout).toContain("renamed at 3.0.0");
  expect(latest.stdout).not.toContain("Update to");
  expect(read("afterborn.lock")).toBe(accepted);
});

test("a fresh init uses final paths and ignores historic input names", ({
  world,
}) => {
  const { cli, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, upgrade);
  write("old.ab", "{{ service }}");
  publish("third");

  expect(
    cli(root, "init", src, dst, "--data", "service=orders", "--yes", "--agent")
      .status
  ).toBe(0);
  expect(read("new")).toBe("orders");
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');
});

test("downgrading across unchanged migration history still requires review", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli } = world;
  write(template, upgrade.replace('version = "3.0.0"', 'version = "3.1.0"'));
  write("old.ab", "{{ service }}");
  publish("newer");

  expect(
    cli(root, "init", src, dst, "--data", "service=orders", "--yes", "--agent")
      .status
  ).toBe(0);

  write(template, upgrade);
  publish("downgrade");

  expect(cli(dst, "outdated", "--agent").stdout).toContain(
    '"kind":"downgrade"'
  );
  expect(cli(dst, "update", "--yes", "--agent").stdout).toContain(
    "REVISION_REVIEW"
  );
  expect(cli(dst, "plan", "--save", "../downgrade", "--agent").status).toBe(0);
  expect(cli(dst, "update", "--plan", "../downgrade", "--agent").status).toBe(
    0
  );
  expect(read("new")).toBe("orders");
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');
});

test("adoption retains the version of an exact tag while following the branch", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli, git } = world;
  write(template, 'format=1\n[questions.name]\ntype="string"\n');
  write("old.ab", "{{ name }}");
  publish("previous");
  git(src, "tag", "v1.0.0");
  git(root, "init", "-b", "main", dst);
  writeFileSync(path.join(dst, "old"), "local");
  world.commitAll(dst, "customized");

  expect(
    cli(
      dst,
      "adopt",
      src,
      "--base",
      "v1.0.0",
      "--data",
      "name=orders",
      "--yes",
      "--agent"
    )
  ).toMatchObject({ status: 0 });
  expect(JSON.parse(read("afterborn.lock"))).toHaveProperty(
    "sources.0.template_version",
    "1.0.0"
  );
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');

  write(template, upgrade);
  write("old.ab", "{{ service }}");
  publish("third");

  expect(cli(dst, "plan", "--save", "../ready", "--agent")).toMatchObject({
    status: 0,
  });
  expect(cli(dst, "update", "--plan", "../ready", "--agent").status).toBe(0);
  expect(read("new")).toBe("local");
});

test("adopting a tag with accepted migrations keeps its implicit version on an unchanged branch", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli, git } = world;
  write(template, upgrade.replace('version = "3.0.0"\n', ""));
  write("old.ab", "{{ service }}");
  publish("third");
  git(src, "tag", "v3.0.0");
  git(root, "init", "-b", "main", dst);
  writeFileSync(path.join(dst, "new"), "orders");
  world.commitAll(dst, "adopt");

  expect(
    cli(
      dst,
      "adopt",
      src,
      "--base",
      "v3.0.0",
      "--data",
      "service=orders",
      "--yes",
      "--agent"
    )
  ).toMatchObject({ status: 0 });
  expect(JSON.parse(read("afterborn.lock"))).toHaveProperty(
    "sources.0.template_version",
    "3.0.0"
  );
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');
});

test("a different native subtree at the same revision cannot inherit another template's version", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli, git } = world;
  write(`a/${template}`, 'format=1\nversion="1.0.0"\n');
  write("a/config", "settings");
  write(`b/${template}`, "format=1\n");
  write("b/config", "settings");
  publish("two templates");

  expect(
    cli(root, "init", src, dst, "--subdir", "a", "--yes", "--agent").status
  ).toBe(0);

  writeFileSync(
    path.join(dst, "afterborn.toml"),
    read("afterborn.toml").replace('subdir = "a"', 'subdir = "b"')
  );
  git(dst, "commit", "-am", "select b");

  expect(cli(dst, "plan", "--save", "../new-root", "--agent").status).toBe(0);
  expect(cli(dst, "update", "--plan", "../new-root", "--agent").status).toBe(0);
  expect(read("afterborn.lock")).not.toContain("1.0.0");
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');
});

test("an unchanged recipe keeps its adopted version during a branch selection", ({
  world,
}) => {
  const { src, dst, write, publish, read } = starter(world);
  const { root, cli, git } = world;
  write("old", "value");
  publish("first");
  git(src, "tag", "v1.0.0");
  git(src, "branch", "stable");
  const rule = path.join(root, "import.toml");
  writeFileSync(
    rule,
    'format=1\n[[migrations]]\nat="1.0.0"\nid="move"\nkind="rename-path"\nfrom="old"\nto="new"\n'
  );
  git(root, "init", "-b", "main", dst);
  writeFileSync(path.join(dst, "new"), "value");
  world.commitAll(dst, "original");

  expect(
    cli(
      dst,
      "adopt",
      src,
      "--recipe",
      rule,
      "--base",
      "v1.0.0",
      "--yes",
      "--agent"
    ).status
  ).toBe(0);

  writeFileSync(
    path.join(dst, "afterborn.toml"),
    read("afterborn.toml").replace("refs/heads/main", "refs/heads/stable")
  );
  git(dst, "commit", "-am", "track stable");

  expect(cli(dst, "outdated", "--agent").stdout).toContain('"kind":"selector"');
  expect(cli(dst, "plan", "--agent").stdout).toContain('"kind":"selector"');
});

const moveFiles = (alpha: string, beta: string) => `format=1
version="2.0.0"
[[migrations]]
id="first"
at="2.0.0"
kind="rename-path"
from="alpha"
to="${alpha}"
[[migrations]]
id="second"
at="2.0.0"
kind="rename-path"
from="beta"
to="${beta}"
`;

test("declared moves cannot swap local edits when Git pairs identical upstream files differently", ({
  world,
}) => {
  const { cli, git, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, 'format=1\nversion="1.0.0"\n');
  write("alpha", "identical\n");
  write("beta", "identical\n");
  publish("two files");

  expect(
    cli(root, "init", src, dst, "--dest", "services", "--yes").status
  ).toBe(0);

  writeFileSync(path.join(dst, "services/alpha"), "keep with alpha\n");
  const before = world.commitAll(dst, "edit only alpha");
  renameSync(path.join(src, "alpha"), path.join(src, "zulu"));
  renameSync(path.join(src, "beta"), path.join(src, "yankee"));
  write(template, moveFiles("zulu", "yankee"));
  publish("move both files");

  const preview = cli(dst, "plan", "--save", "../review", "--agent");

  expect(preview.status).toBe(5);
  expect(preview.stdout).toContain("AMBIGUOUS_MOVE");
  expect(preview.stdout).toContain("services/alpha");
  expect(existsSync(path.join(root, "review"))).toBeFalsy();
  expect(cli(dst, "propose", "--dry-run", "--agent").stdout).toContain(
    "AMBIGUOUS_MOVE"
  );
  expect(cli(dst, "update", "--yes", "--agent").stdout).toContain(
    "AMBIGUOUS_MOVE"
  );
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("services/alpha")).toBe("keep with alpha\n");
  expect(read("services/beta")).toBe("identical\n");
});

const trackTag = (world: World) => {
  const { cli, git, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, 'format=1\n[questions.name]\ntype="string"\n');
  write("old.ab", "{{ name }}");
  publish("first");
  git(src, "tag", "v1.0.0");

  expect(
    cli(
      root,
      "init",
      src,
      dst,
      "--ref",
      "v1.0.0",
      "--data",
      "name=store",
      "--yes"
    ).status
  ).toBe(0);
  expect(cli(dst, "plan", "--agent").stdout).toContain('"changed":false');

  const follow = (ref: string) => {
    const config = read("afterborn.toml").replace(
      /ref = "[^"]+"/u,
      `ref = "${ref}"`
    );

    writeFileSync(path.join(dst, "afterborn.toml"), config);
    git(dst, "commit", "-am", `Follow ${ref}`);
  };

  const accept = (name: string) => {
    const saved = path.join(root, name);

    expect(cli(dst, "plan", "--save", saved, "--agent").status).toBe(0);
    expect(cli(dst, "update", "--plan", saved, "--agent").status).toBe(0);
    expect(cli(dst, "check", "--frozen", "--agent").status).toBe(0);
  };

  const migrate = () => {
    write(template, upgrade);
    write("old.ab", "{{ service }}");
    publish("declare migrations");
  };

  follow("refs/heads/main");
  accept("switch");

  return { src, dst, accept, migrate, follow, read };
};

test("switching a tag to its branch keeps the version for the first migration", ({
  world,
}) => {
  const { dst, migrate, accept, read } = trackTag(world);
  migrate();

  expect(world.cli(dst, "outdated", "--agent").stdout).toContain(
    '"id":"first"'
  );

  accept("move");

  expect(read("new")).toBe("store");
});

test("switching a tag to its branch and a newer tag rejects retroactive migration history", ({
  world,
}) => {
  const { src, dst, follow, accept, migrate } = trackTag(world);
  world.git(src, "tag", "v2.0.0");
  follow("refs/tags/v2.0.0");
  accept("retag");
  follow("refs/heads/main");
  migrate();

  expect(world.cli(dst, "plan", "--agent").stdout).toContain(
    "MIGRATION_HISTORY"
  );
  expect(world.cli(dst, "outdated", "--agent").stdout).toContain(
    "MIGRATION_HISTORY"
  );
});

const similarMoves = (
  world: World,
  destination: "zulu" | "yankee",
  conflict = false
) => {
  const { cli, root } = world;
  const { src, dst, write, publish, read } = starter(world);
  const lines = "1\n2\n3\n4\n5\n6\n7\n";
  const alpha = destination === "yankee" ? "zulu" : "yankee";
  write(template, 'format=1\nversion="1.0.0"\n');
  write("alpha", lines);
  write("beta", lines);

  if (conflict) {
    write("settings", "base\n");
  }

  publish("two identical files");

  expect(cli(root, "init", src, dst, "--yes").status).toBe(0);

  writeFileSync(path.join(dst, "beta"), `${lines}my beta setting\n`);

  if (conflict) {
    writeFileSync(path.join(dst, "settings"), "local\n");
  }

  const before = world.commitAll(dst, "configure beta");

  renameSync(path.join(src, "alpha"), path.join(src, alpha));
  renameSync(path.join(src, "beta"), path.join(src, destination));
  write("yankee", lines.replace("1", "Y"));
  write("zulu", lines.replace("1", "Z"));
  write(template, moveFiles(alpha, destination));

  if (conflict) {
    write("settings", "upstream\n");
  }

  publish("two similar updates");
  const preview = cli(dst, "plan", "--save", "../review", "--agent");

  return { preview, dst, before, read, lines };
};

test("the actual merge rejects an incorrect destination even if diff agrees with both moves", ({
  world,
}) => {
  const { preview, dst, before, read } = similarMoves(world, "zulu");

  expect(preview.stdout).toContain("AMBIGUOUS_MOVE");
  expect(existsSync(path.join(world.root, "review"))).toBeFalsy();
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("beta")).toContain("my beta setting");
});

test("the actual merge keeps an edit at its declared destination when diff guesses differently", ({
  world,
}) => {
  const { preview, dst, lines, read } = similarMoves(world, "yankee");

  expect(preview.status).toBe(0);
  expect(
    world.cli(dst, "update", "--plan", "../review", "--agent").status
  ).toBe(0);
  expect(read("yankee")).toBe(`${lines.replace("1", "Y")}my beta setting\n`);
  expect(read("zulu")).toBe(lines.replace("1", "Z"));
  expect(world.cli(dst, "check", "--frozen").status).toBe(0);
});

test("the actual merge can abort an unrelated conflict after a verified rename", ({
  world,
}) => {
  const { preview, dst, before, read, lines } = similarMoves(
    world,
    "yankee",
    true
  );

  expect(preview.status).toBe(4);
  expect(JSON.parse(preview.stdout)).toMatchObject({
    result: { conflicts: ["settings"] },
  });

  const pending = world.cli(
    dst,
    "update",
    "--plan",
    "../review",
    "--allow-conflicts",
    "--agent"
  );

  expect(pending.stdout).toContain("pending_conflict");
  expect(read("yankee")).toBe(`${lines.replace("1", "Y")}my beta setting\n`);
  expect(world.cli(dst, "update", "--abort").status).toBe(0);
  expect(world.git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(world.git(dst, "status", "--porcelain")).toBe("");
  expect(read("beta")).toBe(`${lines}my beta setting\n`);
});

test("a reused source path cannot transfer a different file's edit to the migration destination", ({
  world,
}) => {
  const { root, cli, git } = world;
  const { src, dst, write, publish, read } = starter(world);
  write(template, 'format=1\nversion="1.0.0"\n');
  write("x", "identical\n");
  write("y", "identical\n");
  publish("same starting bytes");

  expect(cli(root, "init", src, dst, "--dest", "pkg", "--yes").status).toBe(0);

  writeFileSync(path.join(dst, "pkg/x"), "only x\n");
  writeFileSync(
    path.join(dst, "afterborn.toml"),
    read("afterborn.toml").replace('dest = "pkg"', 'dest = "."')
  );
  const before = world.commitAll(dst, "keep x and move the output root");
  git(src, "rm", "x");
  write("pkg/y", "fresh\n");
  write(
    template,
    'format=1\nversion="2.0.0"\n[[migrations]]\nat="2.0.0"\nid="move-y"\nkind="rename-path"\nfrom="y"\nto="pkg/z"\n'
  );
  publish("replace y but retire x");
  const preview = cli(dst, "plan", "--save", "../review", "--agent");

  expect(preview.stdout).toContain("AMBIGUOUS_MOVE");
  expect(existsSync(path.join(root, "review"))).toBeFalsy();
  expect(cli(dst, "update", "--yes", "--agent").stdout).toContain(
    "AMBIGUOUS_MOVE"
  );
  expect(git(dst, "rev-parse", "HEAD")).toBe(before);
  expect(read("pkg/x")).toBe("only x\n");
  expect(existsSync(path.join(dst, "pkg/z"))).toBeFalsy();
});
