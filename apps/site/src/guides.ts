export const downloads = [
  "packages/afterborn/schemas/v1.json",
  "examples/afterborn.toml",
  "examples/service.toml",
  "ci/gitlab.yml",
  "ci/update.sh",
];

const repo = "../../../../../";

export const guideLink = (base: string, href: string) => {
  const root = base.endsWith("/") ? base : `${base}/`;

  if (href.startsWith(repo)) {
    const file = href.slice(repo.length);

    if (downloads.includes(file)) {
      return `${root}files/${file.slice(file.lastIndexOf("/") + 1)}`;
    }

    throw new Error(`No site download for ${href}.`);
  }

  if (href === "/llms.txt") {
    return `${root}llms.txt`;
  }

  const guide = /^\.\/(?<slug>[a-z][a-z-]*)\.mdx?(?<hash>#[\w-]+)?$/u.exec(
    href
  )?.groups;

  if (guide !== undefined) {
    const path = guide.slug === "index" ? "" : `${guide.slug}/`;

    return `${root}docs/${path}${guide.hash ?? ""}`;
  }

  if (href.startsWith("https://") || href.startsWith("#")) {
    return href;
  }

  throw new Error(`Use a relative Markdown file or HTTPS link for ${href}.`);
};
