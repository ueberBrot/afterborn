import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import path from "node:path";
import { text } from "node:stream/consumers";
import type { SecureVersion } from "node:tls";

import { expect } from "vite-plus/test";
import { z } from "zod";

import { AFTERBORN } from "../support/build-afterborn.ts";
import {
  listen,
  localCertificate,
  loopback,
  loopbackCli,
  supervise,
} from "../support/loopback.ts";
import { test } from "../support/world.ts";
import type { World } from "../support/world.ts";
import contracts from "./contracts.json";

type Contract = (typeof contracts)[number];

const token = "only-on-this-loopback";
const username = "synthetic-account";
const otherOrigin = "https://127.0.0.1:1/disallowed";

const routeFor = (provider: string) => {
  const contract = contracts.find(
    (entry) =>
      entry.provider === (provider === "codeberg" ? "forgejo" : provider)
  );

  if (!contract) {
    throw new Error("Unknown fixture contract");
  }

  const prefix = new Map([
    ["github", "/api/v3"],
    ["bitbucket", "/2.0"],
    ["bitbucket-dc", "/rest"],
    ["gitea", "/api/v1"],
    ["forgejo", "/api/v1"],
  ]);

  const endpoint = contract.path
    .replace("{organization}", "team")
    .replace("{workspace}", "team")
    .replace("{project}", "Services");

  return {
    contract,
    pathname: `/mounted${prefix.get(contract.provider) ?? ""}${endpoint}`,
  };
};

const auth = (provider: string) => {
  if (provider === "gitlab") {
    return { privateToken: token, authorization: "" };
  }

  return {
    privateToken: "",
    authorization: ["forgejo", "gitea", "codeberg"].includes(provider)
      ? `token ${token}`
      : `Bearer ${token}`,
  };
};

const sample = (provider: string, part: string) => {
  const slug = `service-${part}`;
  const name = `Services/${slug}`;
  const href = `https://${username}@git.test/${name}.git`;

  const links = {
    clone: [
      { name: "ssh", href: "ssh://git@git.test/project.git" },
      { name: provider === "bitbucket" ? "https" : "http", href },
    ],
  };

  switch (provider) {
    case "azure": {
      return { name: slug, project: { name: "Services" }, remoteUrl: href };
    }

    case "bitbucket": {
      return { full_name: name, links };
    }

    case "bitbucket-dc": {
      return { slug, links, project: { key: "Services" } };
    }

    case "gitlab": {
      return { path_with_namespace: name, http_url_to_repo: href };
    }

    default: {
      return { full_name: name, clone_url: href };
    }
  }
};

const expectedHit = (part: string) => ({
  name: `Services/service-${part}`,
  repo: `https://git.test/Services/service-${part}.git`,
});

const listing = (contract: Contract, first: boolean) => {
  const row = sample(contract.provider, first ? "one" : "two");
  const items = [row];

  if (contract.provider === "azure") {
    return {
      count: 3,
      value: [
        row,
        {
          name: "unrelated",
          project: { name: "Services" },
          remoteUrl: "https://git.test/other",
        },
        sample("azure", "two"),
      ],
    };
  }

  if (contract.collection === "") {
    return items;
  }

  const body = { [contract.collection]: items };

  switch (contract.provider) {
    case "github": {
      return { ...body, total_count: 2, incomplete_results: false };
    }

    case "bitbucket-dc": {
      return { ...body, isLastPage: !first, nextPageStart: 11 };
    }

    case "bitbucket": {
      return {
        ...body,
        next: first ? `${otherOrigin}?page=7&pagelen=2` : undefined,
      };
    }

    default: {
      return { ...body, ok: true };
    }
  }
};

interface Route {
  url: URL;
  method: string;
  auth: { privateToken: string; authorization: string };
}

interface Page {
  code: number;
  data: unknown;
  headers?: Record<string, string | string[]>;
}

const service = async (
  world: World,
  reply: (route: Route, number: number) => Page,
  { identity, version }: { identity?: string; version?: SecureVersion } = {}
) => {
  const { key, cert } = localCertificate(world, identity);
  const history: Route[] = [];

  const server = createServer(
    {
      key: readFileSync(key),
      cert: readFileSync(cert),
      minVersion: version,
      maxVersion: version,
    },
    (req, res) => {
      const route = {
        url: new URL(req.url ?? "/", "https://localhost"),
        method: req.method ?? "",
        auth: {
          privateToken: String(req.headers["private-token"] ?? ""),
          authorization: req.headers.authorization ?? "",
        },
      };

      history.push(route);
      const { code, data, headers } = reply(route, history.length);
      res.writeHead(code, { "Content-Type": "application/json", ...headers });
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data));
    }
  );

  const lease = await listen(world, server, (port) => ({
    host: `https://${loopback}:${port}/mounted`,
  }));

  const search = async (
    provider: string,
    extra: string[] = [],
    query = "service",
    input = token
  ) =>
    await loopbackCli(
      world,
      world.root,
      [
        "search",
        query,
        "--provider",
        provider,
        "--host",
        lease.host,
        "--ca-file",
        cert,
        "--token-stdin",
        "--limit",
        "2",
        ...extra,
      ],
      `${input}\n`
    );

  return { ...lease, history, search, cert };
};

type ProviderExample = ReturnType<typeof listing> | ReturnType<typeof sample>;

const apiObject = z.record(z.string(), z.unknown());

const pathValues = (value: ProviderExample, key: string) => {
  let list: unknown[] = [value];

  for (const part of key.split(".")) {
    const values = list.map((item) => apiObject.parse(item));
    list = part.endsWith("[]")
      ? values.flatMap((item) =>
          z.array(z.unknown()).parse(item[part.slice(0, -2)])
        )
      : values.map((item) => item[part]);
  }

  return list;
};

const validateFields = (
  value: ProviderExample,
  fields: Record<string, string | undefined>
) => {
  for (const [key, type] of Object.entries(fields)) {
    const schema = z.fromJSONSchema({
      type: z
        .enum(["integer", "number", "boolean", "object", "string"])
        .parse(type),
    });

    z.array(schema).min(1).parse(pathValues(value, key));
  }
};

const validPage = (contract: Contract, first: boolean) => {
  const headers: Record<string, string | string[]> = {};

  if (first) {
    headers.link = [
      `<${otherOrigin}>; rel="prev"`,
      `<${otherOrigin}>; rel="next"`,
    ];
  }

  return { code: 200, data: listing(contract, first), headers };
};

const providers = [
  { provider: "github", pages: 2, cursor: "page", expected: "2" },
  { provider: "gitlab", pages: 2, cursor: "page", expected: "2" },
  { provider: "gitea", pages: 2, cursor: "page", expected: "2" },
  { provider: "forgejo", pages: 2, cursor: "page", expected: "2" },
  { provider: "codeberg", pages: 2, cursor: "page", expected: "2" },
  { provider: "bitbucket", pages: 2, cursor: "page", expected: "7" },
  { provider: "bitbucket-dc", pages: 2, cursor: "start", expected: "11" },
  { provider: "azure", pages: 1, cursor: "api-version", expected: "7.1" },
] as const;

test.for(providers)(
  "read-only $provider search matches its upstream contract, with scoped authentication and pagination",
  async ({ provider, pages, cursor, expected }, { world }) => {
    const { contract, pathname } = routeFor(provider);
    const row = sample(contract.provider, "one");

    validateFields(row, contract.fields);
    validateFields(listing(contract, true), contract.metadata);

    const { history, search } = await service(world, (_, index) =>
      validPage(contract, (index - 1) % pages === 0)
    );

    const flags = new Map([
      ["azure", ["--workspace", "team", "--project", "Services"]],
      ["bitbucket", ["--workspace", "team"]],
    ]);

    world.env.PATH = world.home;
    const result = await search(provider, flags.get(provider));

    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain(username);
    expect(result.stdout).not.toContain(token);
    expect(result.stderr).toBe("");

    expect(history).toHaveLength(pages);

    for (const request of history) {
      expect(request.method).toBe("GET");
      expect(request.auth).toStrictEqual(auth(provider));
      expect(request.url.pathname).toBe(pathname);

      for (const [name, type] of Object.entries(contract.query)) {
        const param = request.url.searchParams.get(name);

        const schema =
          type === "string" ? z.string().min(1) : z.string().regex(/^\d+$/u);

        expect(schema.safeParse(param).success).toBeTruthy();
      }
    }

    const last = history.at(-1)?.url.searchParams;

    expect(last?.get(cursor)).toBe(expected);

    expect(result.response.result).toStrictEqual({
      provider,
      pages,
      kind: "provider",
      truncated: false,
      entries: ["one", "two"].map(expectedHit),
    });
  }
);

test.for<Omit<Page, "code"> & { provider: string; truncated: boolean }>([
  {
    provider: "github",
    data: { items: [], total_count: 0, incomplete_results: false },
    truncated: false,
  },
  {
    provider: "github",
    data: { items: [], total_count: 1, incomplete_results: false },
    truncated: true,
  },
  {
    provider: "gitlab",
    data: [],
    headers: { "x-next-page": "2" },
    truncated: true,
  },
  {
    provider: "forgejo",
    data: { ok: true, data: [] },
    headers: { "x-total-count": "1" },
    truncated: true,
  },
  {
    provider: "gitea",
    data: { ok: true, data: [] },
    headers: { link: `<${otherOrigin}>; rel="next"` },
    truncated: true,
  },
])(
  "an empty $provider page stops with truncated=$truncated according to pagination metadata",
  async ({ provider, data, headers, truncated }, { world }) => {
    const { search, history } = await service(world, () => ({
      code: 200,
      data,
      headers,
    }));

    const output = await search(provider);

    expect(history).toHaveLength(1);
    expect(output.response.result).toStrictEqual({
      provider,
      truncated,
      kind: "provider",
      pages: 1,
      entries: [],
    });
  }
);

test.for([
  { reason: "the result limit", parts: ["one", "two"], pages: 1 },
  { reason: "the page limit", parts: ["one"], pages: 8 },
])(
  "GitLab stops at $reason even with another page advertised",
  async ({ parts, pages }, { world }) => {
    const { search, history } = await service(world, (_, index) =>
      index > pages
        ? { code: 500, data: "unexpected page" }
        : {
            code: 200,
            data: parts.map((part) => sample("gitlab", part)),
            headers: { "x-next-page": String(index + 1) },
          }
    );

    const output = await search("gitlab");

    expect(
      history.map(({ url }) => url.searchParams.get("page"))
    ).toStrictEqual(
      Array.from({ length: pages }, (_, index) => String(index + 1))
    );
    expect(output.response.result).toStrictEqual({
      pages,
      kind: "provider",
      provider: "gitlab",
      entries: parts.map(expectedHit),
      truncated: true,
    });
  }
);

test("API failures and redirects never disclose response bodies or trigger credential replay", async ({
  world,
}) => {
  const pages: Page[] = [
    { code: 301, data: token, headers: { location: otherOrigin } },
    { code: 401, data: Buffer.from([255, 254, 253]) },
    { code: 403, data: token },
    { code: 403, data: token, headers: { "x-ratelimit-remaining": "0" } },
    { code: 429, data: token, headers: { "retry-after": "42" } },
    { code: 404, data: token },
    { code: 422, data: token },
    { code: 500, data: token },
    {
      code: 200,
      data: {
        total_count: 1,
        incomplete_results: false,
        items: [{ ...sample("github", "one"), full_name: token }],
      },
    },
    {
      code: 200,
      data: {
        total_count: 1,
        incomplete_results: false,
        items: [
          {
            full_name: "team/app",
            clone_url: `https://git.test/team/${token}.git`,
          },
        ],
      },
    },
    {
      code: 200,
      data: {
        total_count: 1,
        incomplete_results: false,
        items: [
          { full_name: "team/app", clone_url: "https://git.test/app?ref=main" },
        ],
      },
    },
  ];

  const { search, history } = await service(
    world,
    ({ url }) =>
      pages[Number(url.searchParams.get("q"))] ?? {
        code: 500,
        data: "unexpected",
      }
  );

  const failures = [
    "REDIRECT",
    "ACCESS",
    "ACCESS",
    "LIMIT",
    "LIMIT",
    "NOT_FOUND",
    "QUERY",
    "UNAVAILABLE",
    "RESPONSE",
    "RESPONSE",
    "RESPONSE",
  ];

  const results = await Promise.all(
    failures.map(async (failure, index) => ({
      failure,
      result: await search("github", [], String(index)),
    }))
  );

  for (const { failure, result } of results) {
    expect(result.stdout).toContain(`PROVIDER_${failure}`);
    expect(result.stdout).not.toContain(token);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("discovery");
  }

  expect(history).toHaveLength(pages.length);

  const before = history.length;
  const offline = await search("gitlab", ["--offline"]);
  const invalid = await search("github", [], "service", "line\nsecond");

  expect(offline.stdout).toContain("DISCOVERY_OFFLINE");
  expect(invalid.stdout).toContain("PROVIDER_INPUT");
  expect(history).toHaveLength(before);
});

test("search escapes query components and preserves GitHub's incomplete flag after deduplication", async ({
  world,
}) => {
  const { search, history } = await service(world, () => ({
    code: 200,
    data: {
      total_count: 2,
      incomplete_results: true,
      items: [sample("github", "same"), sample("github", "same")],
    },
  }));

  const query = "é & private=true";
  const output = await search("github", [], query);

  const parsed = z
    .object({
      truncated: z.literal(true),
      entries: z.array(z.unknown()).length(1),
    })
    .parse(output.response.result);

  expect(parsed.truncated).toBeTruthy();
  expect(history[0]?.url.searchParams.get("q")).toBe(query);
  expect(history[0]?.url.searchParams.has("private")).toBeFalsy();
});

test("Azure truncates a single page of distinct matches at the requested limit", async ({
  world,
}) => {
  const { search, history } = await service(world, () => ({
    code: 200,
    data: {
      count: 3,
      value: ["one", "two", "three"].map((part) => sample("azure", part)),
    },
  }));

  const output = await search("azure", [
    "--workspace",
    "team",
    "--project",
    "Services",
  ]);

  expect(history).toHaveLength(1);
  expect(output.response.result).toStrictEqual({
    kind: "provider",
    provider: "azure",
    pages: 1,
    entries: ["one", "two"].map(expectedHit),
    truncated: true,
  });
});

test("anonymous requests send neither credential header and classify gateway failures before decoding", async ({
  world,
}) => {
  const { host, cert, history } = await service(world, () => ({
    code: 429,
    data: Buffer.from([255]),
    headers: { "retry-after": "17" },
  }));

  const output = await loopbackCli(world, world.root, [
    "search",
    "service",
    "--provider",
    "gitlab",
    "--host",
    host,
    "--ca-file",
    cert,
  ]);

  expect(output.stdout).toContain("PROVIDER_LIMIT");
  expect(output.stdout).toContain("17 seconds");
  expect(history).toMatchObject([
    { auth: { privateToken: "", authorization: "" } },
  ]);
});

test("an empty Bitbucket page can lead to results, and opaque continuation stops at a partial result", async ({
  world,
}) => {
  const { search, history } = await service(world, (_, index) => ({
    code: 200,
    data:
      index === 1
        ? { values: [], next: `${otherOrigin}?page=5` }
        : {
            values: [sample("bitbucket", "one")],
            next: `${otherOrigin}?cursor=opaque`,
          },
  }));

  const output = await search("bitbucket", ["--workspace", "team"]);

  expect(output.response.result).toMatchObject({
    entries: [{ name: "Services/service-one" }],
    truncated: true,
    pages: 2,
  });
  expect(history.map(({ url }) => url.search)).toStrictEqual([
    "?q=name%20~%20%22service%22&pagelen=2&page=1",
    "?q=name%20~%20%22service%22&pagelen=2&page=5",
  ]);
});

test("Bitbucket Data Center follows an explicit offset after an empty page", async ({
  world,
}) => {
  const { search, history } = await service(world, (_, index) => ({
    code: 200,
    data:
      index === 1
        ? { values: [], isLastPage: false, nextPageStart: 11 }
        : { values: [sample("bitbucket-dc", "one")], isLastPage: true },
  }));

  const output = await search("bitbucket-dc");

  expect(history.map(({ url }) => url.search)).toStrictEqual([
    "?name=service&limit=2&start=0",
    "?name=service&limit=2&start=11",
  ]);
  expect(output.response.result).toStrictEqual({
    kind: "provider",
    provider: "bitbucket-dc",
    pages: 2,
    entries: [expectedHit("one")],
    truncated: false,
  });
});

test("chunked GitHub listings enforce the 4 MiB discovery limit on valid JSON", async ({
  world,
}) => {
  const limit = 4_194_304;

  const body = JSON.stringify({
    total_count: 1,
    incomplete_results: false,
    items: [sample("github", "one")],
  });

  const { search, history } = await service(world, (_, index) => ({
    code: 200,
    headers: { "transfer-encoding": "chunked" },
    data: Buffer.from(body.padEnd(index === 1 ? limit - 1 : limit + 1)),
  }));

  const below = await search("github");

  expect(below.status).toBe(0);
  expect(below.response.result).toMatchObject({
    entries: [expectedHit("one")],
    truncated: false,
  });

  const above = await search("github");

  expect(above.status).toBe(6);
  expect(above.stdout).toContain("PROVIDER_RESPONSE");
  expect(above.stderr).toBe("");
  expect(history).toHaveLength(2);
});

test("invalid API origins give discovery guidance without printing the supplied URL", ({
  world,
}) => {
  const response = world.cli(
    world.root,
    "search",
    "service",
    "--provider",
    "github",
    "--host",
    `https://${token}@git.test`,
    "--agent"
  );

  expect(response.status).toBe(2);
  expect(response.stdout).toContain("PROVIDER_HOST");
  expect(response.stdout).toContain("discovery");
  expect(response.stdout).not.toContain(token);
});

test.for(["TLSv1.2", "TLSv1.3"] as const)(
  "search reads a self-hosted GitLab listing when the server only accepts %s",
  async (version, { world }) => {
    const { search } = await service(
      world,
      () => ({ code: 200, data: [sample("gitlab", "one")] }),
      { version }
    );

    const result = await search("gitlab");

    expect(result.status).toBe(0);
    expect(result.response.result).toMatchObject({
      entries: [expectedHit("one")],
    });
  }
);

test("a provider must prove both trust and host identity before receiving any request", async ({
  world,
}) => {
  const unrelated = path.join(world.home, "other.pem");
  copyFileSync(localCertificate(world, "DNS:localhost").cert, unrelated);

  const { host, history, search, cert } = await service(
    world,
    () => ({ code: 200, data: [] }),
    { identity: "DNS:localhost" }
  );

  const subject = world
    .run(world.home, "openssl", [
      "x509",
      "-in",
      cert,
      "-noout",
      "-subject_hash",
    ])
    .stdout.trim();

  expect(subject).toMatch(/^[0-9a-f]{8}$/u);

  copyFileSync(cert, path.join(world.home, `${subject}.0`));

  world.env.PATH = world.home;

  const dnsSearch = async (...flags: string[]) =>
    await loopbackCli(
      world,
      world.root,
      [
        "search",
        "service",
        "--provider",
        "gitlab",
        "--host",
        host.replace(loopback, "localhost"),
        "--token-stdin",
        ...flags,
      ],
      `${token}\n`
    );

  const untrusted = await dnsSearch();
  const mismatched = await search("gitlab");

  for (const failure of [untrusted, mismatched]) {
    expect(failure.stdout).toContain("PROVIDER_TLS");
    expect(failure.stdout).toContain("--ca-file");
    expect(failure.stdout).not.toContain(token);
    expect(failure.stderr).toBe("");
  }

  expect(history).toStrictEqual([]);

  const trusted = await dnsSearch("--ca-file", cert);

  expect(trusted.status).toBe(0);

  Object.assign(world.env, { SSL_CERT_FILE: cert });
  const inherited = await dnsSearch();

  expect(inherited.status).toBe(0);

  const exclusive = await dnsSearch("--ca-file", unrelated);

  expect(exclusive.status).toBe(6);
  expect(exclusive.stdout).toContain("PROVIDER_TLS");
  expect(history).toHaveLength(2);

  const missing = await dnsSearch("--ca-file", "missing-ca.pem");

  expect(missing.status).toBe(6);

  Reflect.deleteProperty(world.env, "SSL_CERT_FILE");
  Object.assign(world.env, { SSL_CERT_DIR: world.home });
  const directory = await dnsSearch();

  expect(directory.status).toBe(0);
  expect(history).toHaveLength(3);
});

test("a stalled TLS handshake can be cancelled without a transport subprocess", async ({
  world,
}) => {
  const started = Promise.withResolvers<undefined>();

  const server = createTcpServer((socket) => {
    socket.once("data", () => {
      started.resolve(undefined);
    });
  });

  const { host } = await listen(world, server, (port) => ({
    host: `https://${loopback}:${port}`,
  }));

  const child = spawn(
    AFTERBORN,
    ["search", "service", "--provider", "gitlab", "--host", host, "--agent"],
    {
      cwd: world.root,
      env: { ...world.env, PATH: world.home },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  supervise(world.resources, child);
  const closed = once(child, "close");
  const out = text(child.stdout);
  const err = text(child.stderr);
  await Promise.race([started.promise, closed]);
  child.kill("SIGINT");
  await closed;

  expect(child.exitCode).toBe(130);
  await expect(err).resolves.toBe("");
  expect(JSON.parse(await out)).toMatchObject({
    exitCode: 130,
    diagnostics: [{ code: "CANCELLED" }],
  });
});
