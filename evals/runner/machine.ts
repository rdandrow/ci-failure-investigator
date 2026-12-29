// Runs the shop's end-to-end tests once in a container (evals/image/), on one commit.
// Each run gets a new container with its own database and no network, so no run can
// affect the next and nothing outside can change a result.
import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { CaseError, ROOT, type Machine } from "./case.ts";

const IMAGE = "cfi-shop";
const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const run = promisify(execFile);

export type RunSuite = (repoDir: string, commit: string, machine: Machine, out: string) => Promise<void>;

/** Builds the image (a no-op when nothing in it changed). */
export function buildImage(): void {
  try {
    execFileSync("docker", ["build", "-q", "-f", join(ROOT, "evals/image/Dockerfile"), "-t", IMAGE, ROOT], { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    throw new CaseError(`docker build failed: ${e instanceof Error && "stderr" in e ? String(e.stderr).trim() : String(e)}`);
  }
}

export function machineEnv(machine: Machine): string[] {
  return [
    ...(machine.database ? ["--env", `DATABASE=${machine.database}`] : []),
    ...(machine.carrierFailRate !== undefined ? ["--env", `CARRIER_FAIL_RATE=${machine.carrierFailRate}`] : []),
  ];
}

/** Runs the suite and leaves the HTML report and failed.log in `out`. */
export const runInDocker: RunSuite = async (repoDir, commit, machine, out) => {
  const { stdout } = await run("docker", ["create", "--network", "none", "--cpus", "2", ...machineEnv(machine), IMAGE]);
  const id = stdout.trim();
  let stopped = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const archive = spawn("git", ["-C", repoDir, "archive", "--format=tar", commit], { stdio: ["ignore", "pipe", "inherit"] });
      const copy = spawn("docker", ["cp", "-", `${id}:/work/shop`], { stdio: [archive.stdout, "ignore", "inherit"] });
      archive.on("error", reject);
      copy.on("error", reject);
      copy.on("close", (code) => (code === 0 ? resolve() : reject(new CaseError(`docker cp failed (${code})`))));
    });
    // The container's own exit code says only whether the job ran: whether tests failed is
    // in the exit-code file and the report.
    await run("docker", ["start", "-a", id], { timeout: RUN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }).catch((e: Error & { killed?: boolean }) => {
      if (e.killed) throw new CaseError(`the run took longer than ${RUN_TIMEOUT_MS / 60_000} minutes`);
      stopped = e.message.trim(); // the job stopped part-way: its log says why, if it got as far as one
    });
    mkdirSync(out, { recursive: true });
    await run("docker", ["cp", `${id}:/work/out/.`, out]).catch((e: Error) => {
      throw new CaseError(`the container left nothing: ${stopped || e.message}`);
    });
  } finally {
    await run("docker", ["rm", "-f", id]);
  }
  if (!existsSync(join(out, "exit-code")) || !existsSync(join(out, "playwright-report", "index.html"))) {
    const log = join(out, "failed.log");
    throw new CaseError(`the run left no report. The end of its log:\n${existsSync(log) ? readFileSync(log, "utf8").slice(-2000) : "(none)"}`);
  }
};
