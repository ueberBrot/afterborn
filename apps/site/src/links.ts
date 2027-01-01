const base = import.meta.env.BASE_URL.replace(/\/$/u, "");
export const home = `${base}/`;
export const compare = `${home}compare/`;

export const docs = (slug = "") =>
  slug ? `${home}docs/${slug}/` : `${home}docs/`;

export const github = "https://github.com/ueberBrot/afterborn";
export const source = (file: string) => `${github}/blob/main/${file}`;
export const blood = "https://blood-lang.org/";

export const install = `curl -fsSL ${github}/releases/latest/download/install.sh | sh`;
export const installNpm = "npm install -g @ueberbrot/afterborn";
export const mcp = "afterborn mcp --allow-remote";
