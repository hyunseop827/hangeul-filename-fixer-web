// Outside tools the tests cross-check against: Python's zipfile and codecs, Info-ZIP unzip, libarchive's bsdtar and
// macOS ditto. A test that needs a missing tool is skipped, not failed.
import { execFileSync, spawnSync } from "node:child_process";

/** @param {string} command */
export function hasCommand(command) {
  return spawnSync("/bin/sh", ["-c", `command -v ${command}`], { encoding: "utf8" }).status === 0;
}

export const hasPython = hasCommand("python3") && spawnSync("python3", ["-I", "-c", "import zipfile"]).status === 0;

/**
 * Runs a Python script with JSON on stdin and returns its JSON output.
 * @param {string} script @param {unknown} [input]
 */
export function python(script, input = null) {
  const output = execFileSync("python3", ["-I", "-c", script], {
    input: JSON.stringify(input),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024
  });
  return JSON.parse(output);
}
