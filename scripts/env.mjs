// Brings the throwaway environment up (in the order it needs) or destroys it, with its data.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

if (existsSync(".env")) process.loadEnvFile(".env");
process.env.BACKEND_DIR = path.resolve(process.env.BACKEND_DIR ?? "../kladiia-backend");

function compose(...args) {
  const run = spawnSync("docker", ["compose", "-f", "env/compose.yml", ...args], { stdio: "inherit" });
  if (run.status !== 0) process.exit(run.status ?? 1);
}

async function keycloakReady() {
  const url = `http://127.0.0.1:${process.env.E2E_KEYCLOAK_PORT ?? 18180}/realms/kladiia`;
  for (const until = Date.now() + 300_000; Date.now() < until; await new Promise((done) => setTimeout(done, 3000))) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not listening yet */
    }
  }
  throw new Error("Keycloak did not start in 5 minutes");
}

/** The file with the seconds that the clock of the backend is ahead (src/data/clock.ts): there from the start, at zero. */
function resetClock() {
  mkdirSync("env/.clock", { recursive: true });
  writeFileSync("env/.clock/offset", "0");
  writeFileSync("env/.clock/faketime", "+0"); // the one of the database (libfaketime)
}

// Google Drive as the target of the copies is optional (E2E_BACKUP_TARGET=drive:<folder>, with env/.drive/rclone.conf of a client made only for these tests). Whatever is
// configured, nothing is written before it is proved that the folder is the tests' own and that the client can see nothing else (it holds the scope drive.file, which
// only reaches what the client itself created, so the copies of production, made by another client, are out of its sight).
const TARGET = process.env.E2E_BACKUP_TARGET ?? "";
const DRIVE_ON = TARGET.startsWith("drive:");
const DRIVE_DIR = path.resolve("env/.drive");

function rclone(...args) {
  const run = spawnSync("docker", ["run", "--rm", "-e", "RCLONE_DRIVE_USE_TRASH=false", "-v", `${DRIVE_DIR}:/config`, "rclone/rclone:1.69", "--config", "/config/rclone.conf", ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`rclone ${args[0]} failed: ${run.stderr}`);
  return run.stdout;
}

/** The containers that use the configuration run as root and rclone writes it again to renew its token: it is made ours before it is read. */
function reclaimDriveConfig() {
  if (!process.getuid || !existsSync(DRIVE_DIR)) return;
  spawnSync("docker", ["run", "--rm", "-v", `${DRIVE_DIR}:/config`, "--entrypoint", "chown", "rclone/rclone:1.69", "-R", `${process.getuid()}:${process.getgid()}`, "/config"], { stdio: "inherit" });
}

function driveGuard() {
  const folder = TARGET.slice("drive:".length);
  if (!/^kladiia-e2e[A-Za-z0-9_-]*$/.test(folder)) throw new Error(`the folder of Google Drive for the tests must be named kladiia-e2e…, not '${folder}'`);
  if (!existsSync(`${DRIVE_DIR}/rclone.conf`)) throw new Error("env/.drive/rclone.conf is missing");
  reclaimDriveConfig();
  const config = readFileSync(`${DRIVE_DIR}/rclone.conf`, "utf8");
  if (!/^\[drive\]/m.test(config)) throw new Error("rclone.conf has no [drive] remote");
  const scopes = [...config.matchAll(/^scope\s*=\s*(.*)$/gm)].map((match) => match[1].trim());
  if (scopes.length !== 1 || scopes[0] !== "drive.file") throw new Error(`the client of the tests must hold the scope drive.file only, not '${scopes.join(",")}'`);
  const foreign = rclone("lsf", "drive:", "--max-depth", "1").split("\n").map((entry) => entry.trim().replace(/\/$/, "")).filter((entry) => entry && !entry.startsWith("kladiia-e2e"));
  reclaimDriveConfig();
  if (foreign.length > 0) throw new Error(`this Google Drive client sees what is not the tests' (${foreign.length} entries at the root): refusing to write anything`);
  return folder;
}

const action = process.argv[2];
if (action === "down") {
  compose("--profile", "tools", "down", "--volumes", "--remove-orphans");
  resetClock();
} else if (action === "drive-clean") {
  if (DRIVE_ON) {
    const folder = driveGuard();
    spawnSync("docker", ["run", "--rm", "-e", "RCLONE_DRIVE_USE_TRASH=false", "-v", `${DRIVE_DIR}:/config`, "rclone/rclone:1.69", "--config", "/config/rclone.conf", "purge", `drive:${folder}`], { stdio: "inherit" });
  }
} else if (action === "up") {
  if ((process.env.E2E_SECRET ?? "").length < 16) throw new Error("set E2E_SECRET (16 characters or more), see .env.example");
  if (DRIVE_ON) {
    driveGuard();
    process.env.E2E_BACKUP_CONFIG = "./.drive";
  }
  resetClock();
  compose("up", "-d", "--build", "postgres", "redis", "mailpit", "keycloak");
  await keycloakReady();
  compose("run", "--rm", "--build", "--no-deps", "-T", "operations", "all");
  compose("up", "-d", "--build", "--no-deps", "backup");
  compose("up", "-d", "backend", "frontend", "admin", "web", "proxy");
} else {
  throw new Error("usage: node scripts/env.mjs up|down|drive-clean");
}
