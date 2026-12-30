import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import process from "node:process";
import { text } from "node:stream/consumers";
import { setTimeout as delay, setImmediate } from "node:timers/promises";

const controller = new AbortController();

const interrupt = (signal: NodeJS.Signals) => {
  process.exitCode = signal === "SIGINT" ? 130 : 143;
  controller.abort(new Error(`Command interrupted by ${signal}.`));
};

const flushSignals = async () => {
  await setImmediate();
  await setImmediate();
};

const isInterrupted = async (error: Error) => {
  if (controller.signal.aborted && error === controller.signal.reason) {
    return true;
  }

  if ("code" in error && error.code !== undefined) {
    return false;
  }

  if (
    "signal" in error &&
    (error.signal === "SIGINT" || error.signal === "SIGTERM")
  ) {
    interrupt(error.signal);

    return true;
  }

  if ("status" in error && (error.status === 130 || error.status === 143)) {
    await flushSignals();

    return controller.signal.aborted;
  }

  return false;
};

export const runInterruptibly = async <T>(
  execute: () => Promise<T>,
  message: string
) => {
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  try {
    const result = await execute();
    await flushSignals();
    controller.signal.throwIfAborted();

    return result;
  } catch (error) {
    if (!(error instanceof Error && (await isInterrupted(error)))) {
      throw error;
    }

    process.stderr.write(`${message}\n`);

    return null;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
};

const terminateGroup = async (pid: number) => {
  try {
    process.kill(-pid, "SIGTERM");
    await delay(100);
    process.kill(-pid, 0);
    await delay(1700);

    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    )) {
      throw error;
    }
  }
};

export const run = async (
  cwd: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  options: { signal?: AbortSignal; status?: number } = {}
) => {
  const signal = AbortSignal.any([
    controller.signal,
    options.signal ?? AbortSignal.timeout(900_000),
  ]);

  signal.throwIfAborted();

  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const closed = Promise.withResolvers<undefined>();
  let failure: Error | undefined;
  child.once("close", () => {
    closed.resolve(undefined);
  });
  child.once("error", (error) => {
    failure = error;
  });

  let stopping: Promise<void> | undefined;

  const stop = () => {
    const { pid } = child;

    if (pid === undefined || pid <= 1 || stopping !== undefined) {
      return;
    }

    stopping = terminateGroup(pid);
  };

  const cancellation = addAbortListener(signal, stop);

  try {
    const [stdout, stderr] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      closed.promise,
    ]);

    signal.throwIfAborted();

    if (failure !== undefined) {
      throw failure;
    }

    assert.equal(
      child.exitCode,
      options.status ?? 0,
      `${command} exited ${String(child.exitCode)}. ${stderr.slice(0, 400)} ${stdout.slice(0, 200)}`
    );

    return stdout;
  } finally {
    if (
      child.exitCode === null &&
      child.signalCode === null &&
      failure === undefined
    ) {
      stop();
    }

    await closed.promise;
    cancellation[Symbol.dispose]();
    await stopping;
  }
};
