import path from "node:path";

import { z } from "zod";

const targets = [
  {
    provider: "github",
    url: "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json",
    path: "/search/repositories",
    query: {
      q: "string",
      per_page: "integer",
      page: "integer",
    },
    items: "items",
    fields: {
      full_name: "string",
      clone_url: "string",
    },
    metadata: {
      total_count: "integer",
      incomplete_results: "boolean",
    },
  },
  {
    provider: "gitlab",
    url: "https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/api/openapi/openapi_v3.yaml",
    path: "/api/v4/projects",
    query: {
      search: "string",
      per_page: "integer",
      page: "integer",
    },
    items: "",
    fields: {
      path_with_namespace: "string",
      http_url_to_repo: "string",
    },
    metadata: {},
  },
  {
    provider: "gitea",
    url: "https://demo.gitea.com/swagger.v1.json",
    path: "/repos/search",
    query: {
      q: "string",
      page: "integer",
      limit: "integer",
    },
    items: "data",
    fields: {
      full_name: "string",
      clone_url: "string",
    },
    metadata: {
      ok: "boolean",
    },
  },
  {
    provider: "forgejo",
    url: "https://codeberg.org/swagger.v1.json",
    path: "/repos/search",
    query: {
      q: "string",
      page: "integer",
      limit: "integer",
    },
    items: "data",
    fields: {
      full_name: "string",
      clone_url: "string",
    },
    metadata: {
      ok: "boolean",
    },
  },
  {
    provider: "bitbucket",
    url: "https://api.bitbucket.org/swagger.json",
    path: "/repositories/{workspace}",
    query: {
      q: "string",
    },
    items: "values",
    fields: {
      full_name: "string",
      "links.clone[].name": "string",
      "links.clone[].href": "string",
    },
    metadata: {
      next: "string",
    },
  },
  {
    provider: "bitbucket-dc",
    url: "https://developer.atlassian.com/server/bitbucket/10.2.swagger.v3.json",
    path: "/api/latest/repos",
    query: {
      name: "string",
      limit: "number",
      start: "number",
    },
    items: "values",
    fields: {
      slug: "string",
      "project.key": "string",
      links: "object",
    },
    metadata: {
      isLastPage: "boolean",
      nextPageStart: "integer",
    },
  },
  {
    provider: "azure",
    url: "https://raw.githubusercontent.com/MicrosoftDocs/vsts-rest-api-specs/master/specification/git/7.1/git.json",
    path: "/{organization}/{project}/_apis/git/repositories",
    query: {
      "api-version": "string",
    },
    items: "",
    fields: {
      "project.name": "string",
      name: "string",
      remoteUrl: "string",
    },
    metadata: {},
  },
] as const;

const object = z.record(z.string(), z.unknown());
const objects = z.array(object);

type Row = z.infer<typeof object>;

const field = (row: Row, key: string) => object.parse(row[key]);

const lookup = (doc: Row, row: Row) => {
  const ref = z.string().startsWith("#/").optional().parse(row.$ref);

  if (ref === undefined) {
    return row;
  }

  let value = doc;

  for (const part of ref.slice(2).split("/")) {
    value = field(value, part);
  }

  return value;
};

const property = (doc: Row, schema: Row, name: string) => {
  const rows =
    schema.allOf === undefined ? [schema] : objects.parse(schema.allOf);

  for (const item of rows) {
    const properties = object.parse(lookup(doc, item).properties ?? {});

    if (Object.hasOwn(properties, name)) {
      return lookup(doc, field(properties, name));
    }
  }

  throw new Error(`Missing published field ${name}`);
};

const itemSchema = (doc: Row, node: Row) => {
  z.literal("array").parse(node.type);

  return lookup(doc, field(node, "items"));
};

const checkedFields = (
  doc: Row,
  schema: Row,
  expected: Record<string, string>
) => {
  const result: Record<string, string> = {};

  for (const [key, type] of Object.entries(expected)) {
    let row = schema;

    for (const part of key.split(".")) {
      row = part.endsWith("[]")
        ? itemSchema(doc, property(doc, row, part.slice(0, -2)))
        : property(doc, row, part);
    }

    result[key] = z.literal(type).parse(row.type);
  }

  return result;
};

const queryTypes = (params: Row[], expected: Record<string, string>) => {
  const result: Record<string, string> = {};

  for (const [key, type] of Object.entries(expected)) {
    const param = params.find(
      (item) => item.in === "query" && item.name === key
    );

    if (!param) {
      throw new Error(`Missing query parameter ${key}`);
    }

    result[key] = z
      .literal(type)
      .parse(param.type ?? field(param, "schema").type);
  }

  return result;
};

const responseType = (doc: Row, op: Row) => {
  const response = lookup(doc, field(field(op, "responses"), "200"));

  if (response.schema !== undefined) {
    return lookup(doc, field(response, "schema"));
  }

  const media = Object.entries(field(response, "content")).find(([key]) =>
    key.startsWith("application/json")
  );

  if (!media) {
    throw new Error("Missing JSON response type");
  }

  return lookup(doc, field(object.parse(media[1]), "schema"));
};

const download = async (url: string) => {
  const res = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    throw new Error(`Specification unavailable at ${url} (${res.status})`);
  }

  return await res.text();
};

const refresh = async (
  target: (typeof targets)[number],
  dir: string | undefined
) => {
  const text =
    dir === undefined
      ? await download(target.url)
      : await Bun.file(path.join(dir, `${target.provider}.spec`)).text();

  const raw: unknown = target.url.endsWith(".yaml")
    ? Bun.YAML.parse(text)
    : JSON.parse(text.trim());

  const doc = object.parse(raw);
  const route = field(field(doc, "paths"), target.path);
  const op = field(route, "get");
  const params = objects.parse(op.parameters).map((item) => lookup(doc, item));

  const query = queryTypes(params, target.query);
  const schema = responseType(doc, op);

  const collection =
    target.items === "" ? schema : property(doc, schema, target.items);

  const fields = checkedFields(doc, itemSchema(doc, collection), target.fields);
  const metadata = checkedFields(doc, schema, target.metadata);

  return {
    provider: target.provider,
    source: target.url,
    version: z.string().parse(field(doc, "info").version),
    operation: z.string().optional().parse(op.operationId) ?? "GET",
    path: target.path,
    collection: target.items,
    query,
    fields,
    metadata,
  };
};

const args = process.argv.slice(2);

if (args.length !== 0 && (args.length !== 2 || args[0] !== "--from")) {
  throw new Error("Use refresh-providers.ts [--from DIR]");
}

const entries = await Promise.all(
  targets.map(async (target) => await refresh(target, args[1]))
);

await Bun.write(
  new URL("../test/providers/contracts.json", import.meta.url),
  `${JSON.stringify(entries, null, 2)}\n`
);
