---
title: Time a local project
description: Measure how long Afterborn takes to create a project and check it for template updates.
sidebar:
  label: Benchmarks
---

Use these commands to see how project size affects `init` and `plan` on your machine. Both read from local Git repositories.

## Run the four cases

[Build Afterborn](./install.md#build-from-source) and install Hyperfine 2. From the Afterborn checkout, run the following command three times.

```sh
bun run vp run bench -- \
  --case init-1k --case init-10k \
  --case plan-1k --case plan-10k
```

Each run creates temporary repositories and a new directory under `reports/`. Look in `environment.json` for the machine, tool versions and executable digest. For each case, `NAME.json` contains the summary and `NAME.raw.json` contains the individual timings.

## What we measured

The starter contains 1,000 or 10,000 small text files. Each file has a unique numbered first line followed by twelve lines of text.

| Case | Timed command | Result |
| --- | --- | --- |
| Create | `afterborn init ./upstream output --yes --quiet` | A new project with its first Git commit |
| Check | `afterborn plan --offline --quiet` | An empty plan for an unchanged project |

Each case starts with one warm-up. Hyperfine then measures 20 separate invocations. The times include CLI startup and the Git processes that the CLI runs. Building the binary, making the starter, resetting the destination and checking the result happen outside the timer.

The benchmark also counts direct Git commands in a separate run. Creation took 26 calls at both sizes. A check took 59. These counts exclude Git’s own helpers.

## Results

We used the same release build for all three runs on an Apple M1 Max. The table shows the **median in milliseconds** for each group of 20.

| Command | Files | Run 1 | Run 2 | Run 3 |
| --- | ---: | ---: | ---: | ---: |
| `init` | 1,000 | 702 | 1,033 | 551 |
| `init` | 10,000 | 2,476 | 2,451 | 2,733 |
| `plan` | 1,000 | 1,636 | 675 | 704 |
| `plan` | 10,000 | 1,752 | 1,778 | 1,946 |

The [summary](../../../../../README.md#benchmarks) combines all 60 samples per row. Sort the times from shortest to longest. The median is the average of the 30th and 31st times. P95 is the 57th time. Network transfers, changes to file contents and merge conflicts cost different amounts. Measure them separately.

For this set, we used Git 2.98.0 with SHA-1 repositories, Blood 0.0.26, Node 26.15.1 and Hyperfine 2.0.0 on Darwin 25.6.0. The source revisions were `c734f4fcb39b` and `347228e0933a`. Each build produced the same executable with SHA-256 digest `87c80adc03f3dcd9721354335a36363275ac783737358631ecb5aecf3e7f376e`.

To measure an incoming change, run `bun run vp run bench -- --case one-change`. To see which files would change in your own project, run [a preview](./updates.md) in that repository.
