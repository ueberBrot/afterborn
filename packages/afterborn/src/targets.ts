export const targets = [
  {
    id: "macos-arm64",
    platform: "darwin",
    arch: "arm64",
    runner: "macos-15",
    package: "@ueberbrot/afterborn-darwin-arm64",
  },
  {
    id: "linux-arm64",
    platform: "linux",
    arch: "arm64",
    runner: "ubuntu-24.04-arm",
    package: "@ueberbrot/afterborn-linux-arm64",
  },
  {
    id: "linux-x86_64",
    platform: "linux",
    arch: "x64",
    runner: "ubuntu-24.04",
    package: "@ueberbrot/afterborn-linux-x64",
  },
] as const;

const supportedLinux = (glibc: string) => {
  const [major = 0, minor = 0] = glibc.split(".").map(Number);

  return major > 2 || (major === 2 && minor >= 34);
};

export const platformTarget = (system: {
  arch: string;
  platform: string;
  release: string;
  glibc: string;
}) => {
  const target = targets.find(
    (t) => t.platform === system.platform && t.arch === system.arch
  );

  const supported =
    system.platform === "linux"
      ? supportedLinux(system.glibc)
      : Number(system.release.split(".")[0]) >= 24;

  return supported ? target : undefined;
};
