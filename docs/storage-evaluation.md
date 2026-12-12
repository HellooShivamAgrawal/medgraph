# The same evidence in three Relate store modes

Relate 1.6.0 returned the same three Orphanet records, fever statuses and HPOA line numbers from each store mode in both graph editions. The portable starter contains 83,966 nodes and 315,636 relationships. The full research graph in this run contains 229,491 nodes and 1,287,133 relationships. [Saved run](../demo/storage-evaluation.json)

| Orphanet record | Fever in the archive | Fever source line |
| --- | --- | --- |
| ORPHA:79276 | Positive annotation | 286464 |
| ORPHA:56 | No matching annotation | — |
| ORPHA:79273 | Explicit `NOT` annotation | 286439 |

The query requires dark urine and back pain together on one Orphanet record before checking that record for fever. The result hash covers the complete ordered result, including both qualifying finding lines and the positive and `NOT` fever lines. In each edition, a fresh in-memory process reopened in the same directory after the loaded process exited. Without `--load`, it returned zero rows. Each in-memory run with `--load` and each fresh open of either disk store returned the three expected rows. [Evidence query](../queries/negative-evidence.cypher)

## What persisted

Each disk form was opened read-only in an empty working directory with its store copied in. The .rl copy had the same SHA-256 as the original. The directory was created with `relate clone`, then copied and checked file by file. Its node and relationship counts matched the original. The same copied .rl supplied each fresh in-memory process. That process created no persistent store files. Directory byte counts sum ordinary file lengths, including the manifest, snapshots, and WAL and lock files.

## Measurements

| Edition | Store mode | Files | Store bytes | Ready | First result | Peak RSS |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Portable starter | In memory | 0 | 0 | 511.6 ms | 686.7 ms | 271.3 MiB |
| Portable starter | Persistent directory | 9 | 10,181,111 | 547.8 ms | 727.1 ms | 271.8 MiB |
| Portable starter | Single .rl file | 1 | 10,207,232 | 497.1 ms | 672.9 ms | 272.0 MiB |
| Full research | In memory | 0 | 0 | 2029.3 ms | 2223.4 ms | 1,288.5 MiB |
| Full research | Persistent directory | 10 | 85,469,105 | 2196.6 ms | 2388.9 ms | 1,285.0 MiB |
| Full research | Single .rl file | 1 | 85,499,904 | 2002.5 ms | 2188.3 ms | 1,327.5 MiB |

Each timing and RSS cell shows the median of three runs in separate CLI processes on one Apple Silicon Mac. The run order was seeded and interleaved by mode within each edition. Ready time measures from before launching the CLI until its output contains the result of a tiny sentinel statement. First result time extends through the complete next statement's output and timing line. The saved report also records Relate's elapsed time for the evidence statement alone, after the sentinel. Peak RSS is the operating system's high-water mark for the CLI process, including load, query and exit. The table reports the median of those process peaks.

The host's filesystem cache was available throughout, including after the setup copies and between runs. The measurements describe local, fresh-process reads of these copies. They exclude copying, directory cloning, browser work and model inference.

## Reproduce

Use Relate 1.6.0, the portable starter and the matching full research snapshot on macOS or Linux. The runner reads the input files and uses temporary directories for each working copy. `--research` selects a different local research bundle. Compare the recorded input hashes when comparing timings across runs. [Research setup](research-build.md)

```sh
python3 -B scripts/evaluate_storage.py --out data/derived/storage-run.json
python3 -B scripts/evaluate_storage.py --check data/derived/storage-run.json
```

The saved run check requires the report and the checked-in query. The [connected-records study](path-evaluation.md) examines why keeping the source paths matters, and the [grounding study](grounding-evaluation.md) measures a separate local-model task.
