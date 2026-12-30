#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  accessSync,
  constants as mode,
  lstatSync,
  readFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { constants, release } from "node:os";
import path from "node:path";
import process from "node:process";

import { platformTarget } from "./targets.ts";

const failed = (
  message = "START_FAILED — Check that the Afterborn binary can run on this machine."
) => {
  process.stderr.write(`afterborn: ${message}\n`);
  process.exitCode = 125;
};

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null;

const isVersion = (value: unknown): value is string =>
  typeof value === "string" && /^\d+\.\d+(?:\.\d+)?$/u.test(value);

const glibc = () => {
  const report = process.report?.getReport();

  const header =
    isObject(report) && "header" in report ? report.header : undefined;

  const version =
    isObject(header) && "glibcVersionRuntime" in header
      ? header.glibcVersionRuntime
      : undefined;

  return isVersion(version) ? version : "";
};

const versionOf = (file: string | URL, name: string) => {
  const data: unknown = JSON.parse(readFileSync(file, "utf-8"));

  if (!isObject(data) || !("name" in data) || data.name !== name) {
    return "";
  }

  return "version" in data && isVersion(data.version) ? data.version : "";
};

const launch = () => {
  const target = platformTarget({
    arch: process.arch,
    platform: process.platform,
    release: release(),
    glibc: process.platform === "linux" ? glibc() : "",
  });

  if (!target) {
    failed(
      "PLATFORM — Use macOS 15+ on Apple silicon or Linux with glibc 2.34+ on ARM64 or x86-64-v3."
    );

    return;
  }

  let file: string;

  try {
    const manifest = createRequire(import.meta.url).resolve(
      `${target.package}/package.json`
    );

    const version = versionOf(
      new URL("../package.json", import.meta.url),
      "@ueberbrot/afterborn"
    );

    if (!version || versionOf(manifest, target.package) !== version) {
      failed(
        "VERSION — Reinstall @ueberbrot/afterborn with the matching native package."
      );

      return;
    }

    file = path.join(path.dirname(manifest), "afterborn");

    if (!lstatSync(file).isFile()) {
      failed();

      return;
    }

    accessSync(file, mode.X_OK);
  } catch {
    failed(
      `MISSING_BINARY — Reinstall @ueberbrot/afterborn with optional dependencies enabled to get ${target.package}.`
    );

    return;
  }

  const child = spawn(file, process.argv.slice(2), { stdio: "inherit" });

  for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      child.kill(signal);
    });
  }

  child.on("error", () => {
    failed();
  });
  child.on("exit", (status, signal) => {
    process.exitCode =
      status ?? (signal === null ? 125 : 128 + constants.signals[signal]);
  });
};

try {
  launch();
} catch {
  failed();
}
