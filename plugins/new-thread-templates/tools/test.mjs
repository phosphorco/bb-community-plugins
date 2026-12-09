import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const tests = readdirSync(new URL("../test/", import.meta.url))
  .filter(name => /\.test\.tsx?$/.test(name)).sort();
if (!tests.length) throw new Error("No template tests found");
const browser = tests.filter(name => name.startsWith("browser"));
const unit = tests.filter(name => !name.startsWith("browser"));
async function run(suites) {
  for (const files of suites) {
    if (!files.length) continue;
    const child = spawn("bun", ["test", ...files.map(name => "test/" + name)], {
      cwd: root, stdio: "inherit",
    });
    try {
      const [status] = await once(child, "close");
      if (status !== 0) return status ?? 1;
    } catch (error) {
      console.error(error);
      return 1;
    }
  }
  return 0;
}

const browserSuites = browser.map(name => [name]);
if (process.argv.includes("--browser")) {
  process.exitCode = await run(browserSuites);
} else if (process.env.BB_TEMPLATES_PARALLEL_TESTS === "1") {
  // Keep the unit tests together and the browser files in separate, serial
  // processes. Their clocks, globals, and browser diagnostics stay isolated.
  const [unitStatus, browserStatus] = await Promise.all([run([unit]), run(browserSuites)]);
  process.exitCode = unitStatus || browserStatus;
} else {
  process.exitCode = await run([unit, ...browserSuites]);
}
