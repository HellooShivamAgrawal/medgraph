import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

export async function openRelate(binary, database, port) {
  const credentials = `medgraph:${randomBytes(24).toString("hex")}`;
  const endpoint = `http://127.0.0.1:${port}/db/neo4j/query/v2`;
  const child = spawn(binary, [
    "serve", "--database", database, "--read-only",
    "--host", "127.0.0.1", "--http", String(port), "--query-timeout-secs", "10",
  ], {
    env: { ...process.env, RELATE_AUTH: credentials, RELATE_TELEMETRY: "off" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let startupError;
  child.on("error", (error) => { startupError = error; });
  child.stderr.resume();
  child.unref();
  process.once("exit", () => child.kill());
  // A watched server must release its loopback port before its replacement starts.
  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null) process.exit(0);
    child.once("exit", () => process.exit(0));
    child.kill("SIGTERM");
    setTimeout(() => { child.kill("SIGKILL"); process.exit(0); }, 2500).unref();
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  const headers = {
    Authorization: `Basic ${Buffer.from(credentials).toString("base64")}`,
    "Content-Type": "application/json",
  };
  const cache = new Map();
  async function execute(cypher, params) {
    const start = performance.now();
    const response = await fetch(endpoint, {
      method: "POST", headers, body: JSON.stringify({ statement: cypher, parameters: params }),
      signal: AbortSignal.timeout(12000),
    });
    const payload = await response.json();
    if (!response.ok || payload.errors?.length || !payload.data) {
      throw new Error(payload.errors?.[0]?.message ?? `Relate returned HTTP ${response.status}`);
    }
    const { fields, values } = payload.data;
    return {
      rows: values.map((row) => Object.fromEntries(fields.map((key, index) => [key, row[index]]))),
      cypher, elapsed: payload.timings?.elapsed_ms ?? performance.now() - start,
    };
  }

  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (startupError || child.exitCode !== null) {
        throw startupError ?? new Error(`Relate closed during startup. Check the bundle and port ${port}.`);
      }
      try {
        await execute("RETURN 1 AS ready", {});
        return function run(cypher, params = {}, { fresh = false } = {}) {
          if (fresh) return execute(cypher, params);
          const key = JSON.stringify([cypher, params]);
          if (cache.has(key)) return cache.get(key);
          if (cache.size >= 160) cache.delete(cache.keys().next().value);
          const result = execute(cypher, params).catch((error) => {
            if (cache.get(key) === result) cache.delete(key);
            throw error;
          });
          cache.set(key, result);
          return result;
        };
      } catch (error) {
        if (attempt === 49) throw error;
        await delay(120);
      }
    }
  } catch (error) {
    child.kill();
    throw error;
  }
}
