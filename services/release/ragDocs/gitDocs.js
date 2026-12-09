/**
 * Read the RAG docs folder from a remote branch without touching the repo's checkout:
 * fetch origin/<branch>, then `git archive` just that folder into a temp dir.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import simpleGit from "simple-git";

export const SUPPORT_AGENT_RAG_RELATIVE_PATH = "docs/support-agent-rag";

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(stdout.trim()) : reject(new Error(`${cmd} ${args[0]} failed: ${stderr.trim() || `exit ${code}`}`))
    );
  });
}

/** `git archive <ref> <folder> | tar -x -C <dir>`, without a shell. */
function archiveInto(repoPath, ref, refLabel, folder, targetDir) {
  return new Promise((resolve, reject) => {
    const git = spawn("git", ["archive", "--format=tar", ref, folder], { cwd: repoPath });
    const tar = spawn("tar", ["-x", "-C", targetDir]);
    let gitErr = "";
    let tarErr = "";
    git.stderr.on("data", (chunk) => (gitErr += chunk));
    tar.stderr.on("data", (chunk) => (tarErr += chunk));
    git.stdout.pipe(tar.stdin);

    git.on("error", reject);
    tar.on("error", reject);
    // Wait for BOTH processes: tar can close before git's "close" fires.
    const gitDone = new Promise((res) => git.on("close", (code, signal) => res({ code, signal })));
    const tarDone = new Promise((res) => tar.on("close", (code) => res(code)));
    Promise.all([gitDone, tarDone]).then(([{ code: gitCode, signal: gitSignal }, tarCode]) => {
      // If tar died, git gets SIGPIPE: report tar's error, which is the real cause.
      if (tarCode !== 0 && gitSignal) {
        return reject(new Error(`tar failed: ${tarErr.trim() || `exit ${tarCode}`} (git archive killed by ${gitSignal})`));
      }
      if (gitCode !== 0) {
        const detail = gitErr.trim() || (gitSignal ? `killed by ${gitSignal}` : `exit ${gitCode}`);
        return reject(
          new Error(
            /did not match any files/i.test(detail)
              ? `"${folder}" does not exist on ${refLabel}`
              : `git archive failed: ${detail}`
          )
        );
      }
      if (tarCode !== 0) return reject(new Error(`tar failed: ${tarErr.trim() || `exit ${tarCode}`}`));
      resolve();
    });
  });
}

/**
 * @returns {Promise<{ docsDir: string, commit: string, cleanup: () => Promise<void> }>}
 */
export async function exportDocsFromBranch(repoPath, branch, append) {
  if (!repoPath) throw new Error("Missing env var: FLUTTER_APP_REPO_PATH");

  // Rejects names git would not accept as a branch (also blocks option-looking values like "-x").
  await run("git", ["check-ref-format", "--branch", branch], { cwd: repoPath }).catch(() => {
    throw new Error(`Invalid branch name: "${branch}"`);
  });

  append(`Fetching origin/${branch}...`);
  await simpleGit(repoPath)
    .fetch("origin", branch)
    .catch((error) => {
      throw new Error(
        /couldn't find remote ref/i.test(error.message)
          ? `Branch "${branch}" not found on origin`
          : `git fetch origin ${branch} failed: ${error.message.trim()}`
      );
    });
  const commit = await run("git", ["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`], {
    cwd: repoPath,
  }).catch(() => {
    throw new Error(`Branch "${branch}" not found on origin`);
  });

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rag-docs-"));
  const cleanup = () => fs.rm(tmpRoot, { recursive: true, force: true });
  try {
    await archiveInto(repoPath, commit, `branch ${branch}`, SUPPORT_AGENT_RAG_RELATIVE_PATH, tmpRoot);
  } catch (error) {
    await cleanup();
    throw error;
  }

  append(`Docs read from ${branch} @ ${commit.slice(0, 7)} (${SUPPORT_AGENT_RAG_RELATIVE_PATH})`);
  return { docsDir: path.join(tmpRoot, SUPPORT_AGENT_RAG_RELATIVE_PATH), commit, cleanup };
}
