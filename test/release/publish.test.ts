import { hash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { targets } from "../../packages/afterborn/src/targets.ts";
import { archiveName, digest, product } from "../../scripts/release/archive.ts";
import {
  decide,
  notesFor,
  github,
  repository,
} from "../../scripts/release/intent.ts";
import { packageNames } from "../../scripts/release/pack.ts";
import { pagesRelease } from "../../scripts/release/pages.ts";
import { publishPackages } from "../../scripts/release/registry.ts";
import type { Artifact, Publication } from "../../scripts/release/registry.ts";
import { download } from "./download.ts";

const current = "0.10.0";
const previous = "0.9.0";
const log = `# Changes\n\n## ${current}\n\n### Minor\n\nShip this.\n\n## ${previous}\n\nPrevious.\n`;

const packages = packageNames.map((name) => ({
  name,
  version: current,
  file: name,
  integrity: `sha512-${hash("sha512", name, "base64")}`,
}));

const [first, second] = packages;

if (first === undefined || second === undefined) {
  throw new Error("Expected platform packages");
}

const missing = () => new Response(null, { status: 404 });

const binaries = Object.fromEntries(
  targets.map((item) => [item.package, current])
);

const launcher = {
  bin: { afterborn: "dist/command.js" },
  optionalDependencies: binaries,
};

type LauncherManifest = Partial<typeof launcher>;

const registry = (
  config: {
    existing?: Artifact[];
    delayed?: string;
    tagDelay?: boolean;
    appears?: Artifact;
    fail?: string;
    latest?: string;
    damaged?: string;
    withdraw?: string;
    wrapper?: LauncherManifest;
  } = {}
) => {
  const stored = new Map(
    (config.existing ?? []).map((item) => [item.name, item])
  );

  const published: string[] = [];
  const waiting: string[] = [];
  let delayed = config.delayed ?? null;
  let tagDelay = config.tagDelay === true;
  let failure = config.fail ?? null;

  const read = (url: string) => {
    const route = decodeURIComponent(new URL(url).pathname).slice(1);
    const binary = route.endsWith(".tgz");
    const name = binary ? route.slice(0, -4) : route;
    const found = stored.get(name);

    if (found === undefined) {
      return missing();
    }

    if (binary) {
      if (delayed === name) {
        delayed = null;
        waiting.push(name);

        if (config.appears !== undefined) {
          stored.set(config.appears.name, config.appears);
        }

        return missing();
      }

      if (config.withdraw === name) {
        stored.delete(name);
      }

      return new Response(config.damaged === name ? "damaged" : name);
    }

    const dist = {
      integrity: found.integrity,
      tarball: `https://registry.npmjs.org/${name}.tgz`,
    };

    let latest = config.latest ?? current;

    if (name === product && tagDelay) {
      latest = previous;
      tagDelay = false;
      waiting.push("latest");
    }

    const entry = { name, dist, version: current };

    return Response.json({
      name,
      "dist-tags": { latest },
      versions: {
        [current]:
          name === product
            ? { ...entry, ...(config.wrapper ?? launcher) }
            : entry,
      },
    });
  };

  const operations: Publication = {
    read,
    guard: async () => {
      await Promise.resolve();
    },
    attempts: 3,
    publish: async (item) => {
      await Promise.resolve();

      if (item.name === failure) {
        failure = null;

        throw new Error("network interruption");
      }

      if (stored.has(item.name)) {
        throw new Error("Duplicate upload");
      }

      stored.set(item.name, item);
      published.push(item.name);
    },
    pause: async () => {
      await Promise.resolve();
    },
  };

  return { operations, read, published, waiting };
};

describe("release decisions", () => {
  it("requires version intent and takes only this version's notes", () => {
    expect(decide(previous, previous, true, log).next).toBe("version");
    expect(decide(current, current, false, log).next).toBe("none");
    expect(decide("0.0.0", "0.0.0", false, "").next).toBe("none");
    expect(decide(previous, current, false, log)).toStrictEqual({
      next: "release",
      notes: "### Minor\n\nShip this.",
    });
    expect(() => decide(current, previous, false, log)).toThrow("advance");
    expect(() => decide(current, "0.0.0", false, log)).toThrow("advance");
    expect(() => decide(previous, current, true, log)).toThrow("separate");
    expect(() => notesFor(log + log, current)).toThrow("one changelog entry");
    expect(() => notesFor("## 0.10.0\n", current)).toThrow(
      "Missing release notes"
    );
  });
});

describe("ordered package publication", () => {
  it("resumes after a partial release, waits for delayed tarballs and makes completed retries read-only", async () => {
    const r = registry({ fail: second.name, delayed: first.name });

    await expect(publishPackages(packages, r.operations)).rejects.toThrow(
      "interruption"
    );
    expect(r.published).toStrictEqual([first.name]);
    expect(r.waiting).toStrictEqual([first.name]);

    await publishPackages(packages, r.operations);
    await publishPackages(packages, r.operations);

    expect(r.published).toStrictEqual(packageNames);
    expect(r.published.at(-1)).toBe(product);
  });

  it("waits for a listed version with a temporarily unavailable tarball without publishing it again", async () => {
    const r = registry({ existing: [first], delayed: first.name });
    await publishPackages(packages, r.operations);

    expect(r.published).toStrictEqual(packageNames.slice(1));
    expect(r.waiting).toStrictEqual([first.name]);
  });

  it("refreshes missing versions when a concurrent publish completes during preflight", async () => {
    const setup = { existing: [second], delayed: second.name };
    const appeared = registry({ ...setup, appears: first });
    await publishPackages(packages, appeared.operations);

    expect(appeared.published).toStrictEqual(packageNames.slice(2));

    const changed = registry({
      ...setup,
      appears: { ...first, integrity: "sha512-other" },
    });

    await expect(publishPackages(packages, changed.operations)).rejects.toThrow(
      "Published bytes differ"
    );
    expect(changed.published).toStrictEqual([]);
  });

  it("waits for the launcher tag even when its tarball is ready", async () => {
    const delayedTag = registry({ existing: packages, tagDelay: true });
    await publishPackages(packages, delayedTag.operations);

    expect(delayedTag.waiting).toStrictEqual(["latest"]);
    expect(delayedTag.published).toStrictEqual([]);

    const stale = registry({ existing: packages, latest: previous });

    await expect(publishPackages(packages, stale.operations)).rejects.toThrow(
      "Timed out"
    );
    expect(stale.published).toStrictEqual([]);
  });

  it("rechecks main after the final registry read for a missing launcher", async () => {
    const service = registry({ existing: packages.slice(0, -1) });
    let checks = 0;

    const ops: Publication = {
      ...service.operations,
      read: async (url) => {
        if (decodeURIComponent(url).endsWith(`/${product}`)) {
          checks += 1;
        }

        return await service.operations.read(url);
      },
      guard: async () => {
        if (checks > 1) {
          throw new Error("main advanced");
        }

        await Promise.resolve();
      },
    };

    await expect(publishPackages(packages, ops)).rejects.toThrow(
      "main advanced"
    );
    expect(service.published).toStrictEqual([]);
  });

  it("checks every existing release before uploading or replacing anything", async () => {
    const invalid = registry({
      existing: [{ ...second, integrity: "sha512-other" }],
    });

    const damaged = registry({
      existing: [second],
      delayed: second.name,
      damaged: second.name,
    });

    const ahead = registry({ existing: [first], latest: "1.0.0" });

    await expect(publishPackages(packages, invalid.operations)).rejects.toThrow(
      "Published bytes differ"
    );
    await expect(publishPackages(packages, damaged.operations)).rejects.toThrow(
      "tarball checksum"
    );
    await expect(publishPackages(packages, ahead.operations)).rejects.toThrow(
      "newer version"
    );
    expect([
      ...invalid.published,
      ...damaged.published,
      ...ahead.published,
    ]).toStrictEqual([]);
  });

  it("withholds the launcher when a verified platform disappears after preflight", async () => {
    const r = registry({
      existing: packages.slice(0, -1),
      withdraw: first.name,
    });

    await expect(publishPackages(packages, r.operations)).rejects.toThrow(
      "A required platform package is not available"
    );
    expect(r.published).toStrictEqual([]);
  });

  it("never proceeds to a dependent package on timeout, registry failure or missing platform", async () => {
    const r = registry();

    await expect(
      publishPackages(packages.slice(1), r.operations)
    ).rejects.toThrow("platform packages");
    await expect(
      publishPackages(packages, {
        ...r.operations,
        read: () => new Response(null, { status: 403 }),
      })
    ).rejects.toThrow("403");
    await expect(
      publishPackages(packages, { ...r.operations, read: missing })
    ).rejects.toThrow("Timed out");
    expect(r.published).toStrictEqual([first.name]);
  });
});

const downloads = (
  suffix = "",
  script = readFileSync("install.sh", "utf-8")
) => {
  const files = new Map<string, string>(
    targets.map((item) => [archiveName(item), item.id + suffix])
  );

  files.set("install.sh", script);
  files.set(
    "SHA256SUMS.txt",
    [...files]
      .map(([file, body]) => `${digest(Buffer.from(body))}  ${file}\n`)
      .join("")
  );

  const assets = [...files].map(([name, body]) => ({
    name,
    state: "uploaded",
    digest: `sha256:${digest(Buffer.from(body))}`,
  }));

  return { files, assets };
};

describe("site installation targets", () => {
  const sha = "b".repeat(40);

  const settings = {
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_REF_PROTECTED: "true",
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY: repository,
    HAS_PAGES: "true",
    AFTERBORN_PAGES: "enabled",
  };

  const { files: inventory, assets: published } = downloads();

  const live = (
    config?: Parameters<typeof registry>[0],
    assets = published,
    { id = 9, commit = sha, files = inventory } = {}
  ) => {
    const npm = registry(config ?? { existing: packages });

    return (url: string) => {
      if (url.startsWith("https://registry.npmjs.org/")) {
        return npm.read(url);
      }

      if (url === `${github}/releases/latest`) {
        return Response.json({
          id,
          assets,
          tag_name: `v${current}`,
          draft: false,
          prerelease: false,
        });
      }

      if (url === `${github}/git/ref/tags/v${current}`) {
        return Response.json({ object: { sha: commit, type: "commit" } });
      }

      if (url === `${github}/git/ref/heads/main`) {
        return Response.json({ object: { sha } });
      }

      if (
        url ===
        `https://raw.githubusercontent.com/${repository}/v${current}/install.sh`
      ) {
        return new Response(readFileSync("install.sh", "utf-8"));
      }

      const file = download(files, current, url);

      return file === undefined ? missing() : new Response(file);
    };
  };

  it("keeps the source guide offline when deployment is disabled", async () => {
    const off = () => {
      throw new Error(`Unexpected download for ${sha}`);
    };

    await Promise.all(
      [{ HAS_PAGES: "false" }, { AFTERBORN_PAGES: "" }].map(async (options) => {
        await expect(
          pagesRelease({ ...settings, ...options }, current, sha, off)
        ).resolves.toBeNull();
      })
    );

    await expect(pagesRelease(settings, "0.0.0", sha, off)).resolves.toBeNull();
    await expect(
      pagesRelease(settings, current, sha, missing)
    ).resolves.toBeNull();
  });

  it("binds a successful build to the protected branch, release and checkout", async () => {
    const ready = await pagesRelease(settings, current, sha, live());

    expect(ready?.version).toBe(current);
    expect(ready?.identity).toMatch(/^[a-f0-9]{64}$/u);
    await expect(pagesRelease(settings, previous, sha, live())).rejects.toThrow(
      "differs"
    );
    await expect(
      pagesRelease(settings, current, "a".repeat(40), live())
    ).rejects.toThrow("checked out commit");
    await expect(
      pagesRelease(
        { ...settings, GITHUB_REF_PROTECTED: "false" },
        current,
        sha,
        live()
      )
    ).rejects.toThrow("GITHUB_REF_PROTECTED");

    const moved = live();

    await expect(
      pagesRelease(settings, current, sha, (url) =>
        url.endsWith("/heads/main")
          ? Response.json({ object: { sha: "a".repeat(40) } })
          : moved(url)
      )
    ).rejects.toThrow("newer commit");
  });

  it("rechecks each public download after approval and on a deployment retry", async () => {
    const served = live();
    const archive = archiveName(targets[0]);
    const ready = await pagesRelease(settings, current, sha, served);

    const deploy = {
      ...settings,
      DEPLOY_VERSION: current,
      DEPLOY_IDENTITY: ready?.identity,
    };

    await expect(
      pagesRelease(deploy, current, sha, served)
    ).resolves.toStrictEqual(ready);
    await expect(pagesRelease(deploy, current, sha, missing)).rejects.toThrow(
      "no longer available"
    );
    await expect(
      pagesRelease(
        { ...deploy, DEPLOY_VERSION: previous },
        current,
        sha,
        served
      )
    ).rejects.toThrow("no longer available");
    await expect(
      pagesRelease(deploy, current, sha, (url) =>
        url.endsWith(archive) ? missing() : served(url)
      )
    ).rejects.toThrow("Missing public download");
    await expect(
      pagesRelease(deploy, current, sha, live({ existing: packages.slice(1) }))
    ).rejects.toThrow("not available");
  });

  it("keeps the same release, tag commit and verified artifacts between build and deployment", async () => {
    const built = await pagesRelease(settings, current, sha, live());

    const deploy = {
      ...settings,
      DEPLOY_VERSION: current,
      DEPLOY_IDENTITY: built?.identity,
    };

    const replacement = downloads("-rebuilt");

    const packagesChanged = (url: string) => {
      const bytes = "replacement";

      const service = live({
        existing: packages.map((pkg) =>
          pkg.name === first.name
            ? { ...pkg, integrity: `sha512-${hash("sha512", bytes, "base64")}` }
            : pkg
        ),
      });

      if (url.endsWith(`/${first.name}.tgz`)) {
        return new Response(bytes);
      }

      return service(url);
    };

    await expect(
      pagesRelease(
        deploy,
        current,
        sha,
        live(undefined, published.toReversed())
      )
    ).resolves.toStrictEqual(built);

    await Promise.all(
      [
        live(undefined, published, { id: 10 }),
        live(undefined, published, { commit: "d".repeat(40) }),
        live(undefined, replacement.assets, { files: replacement.files }),
        packagesChanged,
      ].map(async (moved) => {
        await expect(pagesRelease(deploy, current, sha, moved)).rejects.toThrow(
          "changed after the site build"
        );
      })
    );

    await expect(
      pagesRelease(
        { ...settings, DEPLOY_VERSION: current },
        current,
        sha,
        live()
      )
    ).rejects.toThrow("changed after the site build");
    await expect(
      pagesRelease(deploy, current, sha, (url) =>
        url.includes("/ref/tags/") ? missing() : live()(url)
      )
    ).rejects.toThrow("published tag");
  });

  it("requires the exact public asset list and GitHub digests, including the checksum file", async () => {
    await Promise.all(
      published.map(async (entry) => {
        const mismatch = published.map((item) =>
          item === entry ? { ...item, digest: "sha256:different" } : item
        );

        await expect(
          pagesRelease(settings, current, sha, live(undefined, mismatch))
        ).rejects.toThrow("Existing release asset differs");
      })
    );

    await expect(
      pagesRelease(settings, current, sha, live(undefined, published.slice(1)))
    ).rejects.toThrow("missing or unfinished");
    await expect(
      pagesRelease(
        settings,
        current,
        sha,
        live(undefined, [...published, ...published])
      )
    ).rejects.toThrow("Unexpected release asset");
  });

  it("accepts normalized bin paths and rejects unusable launcher metadata", async () => {
    const verify = async (wrapper: LauncherManifest) =>
      await pagesRelease(
        settings,
        current,
        sha,
        live({ existing: packages, wrapper })
      );

    await expect(
      verify({ ...launcher, bin: { afterborn: "./dist/command.js" } })
    ).resolves.toMatchObject({ version: current });

    await Promise.all(
      [
        {},
        { bin: launcher.bin },
        { ...launcher, bin: { afterborn: "dist/index.js" } },
        { ...launcher, optionalDependencies: {} },
        {
          ...launcher,
          optionalDependencies: { ...binaries, [first.name]: previous },
        },
      ].map(async (wrapper) => {
        await expect(verify(wrapper)).rejects.toThrow(
          /bin|optionalDependencies|every native package/u
        );
      })
    );
  });

  it("checks the released installer against the source even when all download checksums agree", async () => {
    const changed = downloads("", "unexpected script");

    await expect(
      pagesRelease(
        settings,
        current,
        sha,
        live(undefined, changed.assets, { files: changed.files })
      )
    ).rejects.toThrow("Published installer differs");
  });

  it("refuses a missing or changed installer and stale or damaged npm packages", async () => {
    const service = live();

    await Promise.all(
      [missing(), new Response("changed")].map(async (response) => {
        await expect(
          pagesRelease(settings, current, sha, (url) =>
            url.endsWith("/install.sh") ? response : service(url)
          )
        ).rejects.toThrow("installer");
      })
    );

    await Promise.all(
      [
        { existing: packages.slice(1) },
        { existing: packages, tagDelay: true },
        { existing: packages, damaged: second.name },
      ].map(async (options) => {
        await expect(
          pagesRelease(settings, current, sha, live(options))
        ).rejects.toThrow(/not available|checksum mismatch/u);
      })
    );
  });
});
