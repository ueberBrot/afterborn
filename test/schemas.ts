import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { version } from "../packages/afterborn/package.json";
import {
  commandSchemas,
  planSchema,
  responseSchema,
} from "./support/protocol.ts";

type Schema = z.core.JSONSchema.JSONSchema;

const commands = commandSchemas();

const combined = z.toJSONSchema(
  z.strictObject({ reply: responseSchema, savedPlan: planSchema, ...commands }),
  {
    target: "draft-2020-12",
    cycles: "ref",
    reused: "ref",
    override: ({ jsonSchema }) => {
      if (
        jsonSchema.type === "number" &&
        jsonSchema.const === undefined &&
        jsonSchema.enum === undefined
      ) {
        jsonSchema.minimum ??= Number.MIN_SAFE_INTEGER;
        jsonSchema.maximum ??= Number.MAX_SAFE_INTEGER;
      }
    },
  }
);

const definition = (key: string) => {
  const selected = combined.properties?.[key];

  if (selected === undefined || selected === true || selected === false) {
    throw new TypeError(`Missing schema definition ${key}`);
  }

  return selected;
};

const examples = [
  {
    schemaVersion: 1,
    command: "version",
    status: "ok",
    exitCode: 0,
    offline: false,
    diagnostics: [],
    nextActions: [],
    result: { version },
  },
  {
    schemaVersion: 1,
    command: "init",
    status: "error",
    exitCode: 2,
    offline: false,
    diagnostics: [
      {
        code: "USAGE",
        severity: "error",
        message:
          "Unexpected or missing operand. Check the example for this command.",
        fix: "Check this command's operands and flags in the command reference.",
        projectState: "unchanged",
      },
    ],
    nextActions: [
      {
        argv: ["afterborn", "help", "init", "--json"],
        reason:
          "See the accepted operands, examples and flags for this command.",
      },
    ],
    result: null,
  },
];

const reply = { $ref: "#/$defs/reply" };
const byCommand: Record<string, Schema> = {};

for (const command of Object.keys(commands)) {
  byCommand[command] = {
    $anchor: command,
    title: `afterborn ${command}`,
    ...definition(command),
  };
}

export const schema: Schema = {
  $schema: combined.$schema,
  title: "Afterborn CLI and agent replies v1",
  description:
    "One JSON result from --agent or --json. Use the savedPlan anchor for a review file. The native CLI validates approval, provenance and state before writing.",
  ...reply,
  examples,
  $defs: {
    ...byCommand,
    savedPlan: {
      $anchor: "savedPlan",
      title: "Afterborn saved plan v1",
      ...definition("savedPlan"),
    },
    reply: definition("reply"),
    ...combined.$defs,
  },
};

const directory = new URL("../packages/afterborn/schemas/", import.meta.url);
const destination = new URL("v1.json", directory);

if (import.meta.main && process.argv.includes("--write")) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(destination, `${JSON.stringify(schema, null, 2)}\n`);
} else if (
  !isDeepStrictEqual(JSON.parse(readFileSync(destination, "utf-8")), schema)
) {
  throw new Error(
    "The published CLI schema has drifted. Run vp run refresh:schemas and review the changes."
  );
}
