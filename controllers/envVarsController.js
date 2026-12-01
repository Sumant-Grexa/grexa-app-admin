import { readFileSync, writeFileSync, existsSync } from "fs";
import { join } from "path";
import { exec } from "child_process";
import { promisify } from "util";
import { getEnvs } from "../config/environments.js";

const execAsync = promisify(exec);
const ENV_VARS_PASSWORD = process.env.ENV_VARS_PASSWORD || "grexa@envvars";
const BUILD_RUNNER_CLEAN_CMD = "dart run build_runner clean";
const BUILD_RUNNER_BUILD_CMD = "dart run build_runner build --delete-conflicting-outputs";

function appendOutput(log, output) {
  if (!output) return;
  log.push(...String(output).trim().split("\n").filter(Boolean));
}

function appendExecError(log, err) {
  if (err?.stdout) appendOutput(log, err.stdout);
  if (err?.stderr) appendOutput(log, err.stderr);
}

async function runBuildRunner(repoPath, log) {
  log.push(`→ Running: ${BUILD_RUNNER_CLEAN_CMD}`);
  const cleanResult = await execAsync(BUILD_RUNNER_CLEAN_CMD, { cwd: repoPath });
  appendOutput(log, cleanResult.stdout);
  appendOutput(log, cleanResult.stderr);

  log.push(`→ Running: ${BUILD_RUNNER_BUILD_CMD}`);
  const buildResult = await execAsync(BUILD_RUNNER_BUILD_CMD, { cwd: repoPath });
  appendOutput(log, buildResult.stdout);
  appendOutput(log, buildResult.stderr);

  log.push("✓ build_runner completed");
}

function ensureEnvVarsPassword(password, res) {
  if (password !== ENV_VARS_PASSWORD) {
    res.status(401).json({ error: "Wrong password" });
    return false;
  }
  return true;
}

function getEnvById(envId) {
  return getEnvs()[envId];
}

export async function readEnvVars(req, res) {
  const { envId } = req.params;
  const { password } = req.body;

  if (!ensureEnvVarsPassword(password, res)) return;

  const env = getEnvById(envId);
  if (!env) return res.status(404).json({ error: "Environment not found" });

  const devPath  = join(env.repoPath, ".env.dev");
  const prodPath = join(env.repoPath, ".env.prod");

  res.json({
    devContent:  existsSync(devPath)  ? readFileSync(devPath,  "utf-8") : "",
    prodContent: existsSync(prodPath) ? readFileSync(prodPath, "utf-8") : "",
  });
}

export async function writeEnvVars(req, res) {
  const { envId } = req.params;
  const { password, devContent, prodContent } = req.body;

  if (!ensureEnvVarsPassword(password, res)) return;

  const env = getEnvById(envId);
  if (!env) return res.status(404).json({ error: "Environment not found" });

  const log = [];

  if (devContent !== undefined) {
    writeFileSync(join(env.repoPath, ".env.dev"), devContent, "utf-8");
    log.push("✓ Written .env.dev");
  }
  if (prodContent !== undefined) {
    writeFileSync(join(env.repoPath, ".env.prod"), prodContent, "utf-8");
    log.push("✓ Written .env.prod");
  }

  try {
    await runBuildRunner(env.repoPath, log);
    res.json({ ok: true, log });
  } catch (err) {
    appendExecError(log, err);
    log.push(`✗ build_runner failed: ${err.message}`);
    res.status(500).json({ error: "build_runner failed", log });
  }
}
