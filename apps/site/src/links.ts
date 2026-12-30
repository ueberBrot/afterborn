const base = import.meta.env.BASE_URL.replace(/\/$/u, "");
export const home = `${base}/`;

export const docs = (slug = "") =>
  slug ? `${home}docs/${slug}/` : `${home}docs/`;

export const github = "https://github.com/ueberBrot/afterborn";
export const source = (file: string) => `${github}/blob/main/${file}`;
export const blood = "https://blood-lang.org/";

const publicVersion = process.env.AFTERBORN_SITE_RELEASE;

export const release =
  publicVersion !== undefined &&
  /^\d+\.\d+\.\d+$/u.test(publicVersion) &&
  publicVersion !== "0.0.0"
    ? publicVersion
    : undefined;

export const getStarted =
  release === undefined ? "Build from source" : "Install Afterborn";
