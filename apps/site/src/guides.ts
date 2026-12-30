export const downloads = [
  "packages/afterborn/schemas/v1.json",
  "examples/afterborn.toml",
  "examples/service.toml",
  "examples/ci/github.yml",
  "examples/ci/gitlab.yml",
  "examples/ci/propose.sh",
];

const repo = "../../../../../";

export const guideLink = (first: boolean, href: string) => {
  const docs = first ? "./" : "../";
  const site = first ? "../" : "../../";

  if (href === `${repo}README.md#build-from-source`) {
    return `${site}#install`;
  }

  if (href === `${repo}README.md#benchmarks`) {
    return `${site}#benchmarks`;
  }

  if (href.startsWith(repo)) {
    const file = href.slice(repo.length);

    if (downloads.includes(file)) {
      return `${site}files/${file.slice(file.lastIndexOf("/") + 1)}`;
    }

    throw new Error(`No site download for ${href}.`);
  }

  const guide = /^\.\/(?<slug>[a-z][a-z-]*)\.md(?<hash>#[\w-]+)?$/u.exec(
    href
  )?.groups;

  if (guide !== undefined) {
    const path = guide.slug === "index" ? "" : `${guide.slug}/`;

    return `${docs}${path}${guide.hash ?? ""}`;
  }

  if (href.startsWith("https://") || href.startsWith("#")) {
    return href;
  }

  throw new Error(`Use a relative Markdown file or HTTPS link for ${href}.`);
};
