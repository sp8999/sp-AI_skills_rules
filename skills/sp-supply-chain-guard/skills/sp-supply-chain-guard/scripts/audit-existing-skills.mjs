#!/usr/bin/env node
// Audit already-installed skills, slash-command Markdown files, plugins, and declarative/config skill sources
// for selected agents only. Read-only: this script never edits allowlists or harness config.
// It prints an evaluation report; a human decides what to allowlist.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, readlink, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function argValues(name) {
  const vals = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1]) {
      vals.push(args[i + 1]);
      i++;
    }
  }
  return vals;
}

const agentsArg = argValue("--agents");
if (!agentsArg) {
  console.error(
    "Usage: node audit-existing-skills.mjs --agents antigravity,opencode1,opencode2,codex,claude [--project <path>] [--add-dir <path> ...] [--out <dir>] [--home <path>]",
  );
  console.error("Only selected agents are scanned, to avoid reading unused harnesses.");
  process.exit(64);
}

const selected = new Set(agentsArg.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
const valid = new Set(["antigravity", "opencode1", "opencode2", "codex", "claude"]);
for (const agent of selected) {
  if (!valid.has(agent)) {
    console.error(`Unknown agent: ${agent}`);
    process.exit(64);
  }
}

const home = path.resolve(argValue("--home") ?? os.homedir());
const project = argValue("--project") ? path.resolve(argValue("--project")) : undefined;
const addDirs = argValues("--add-dir").map((d) => path.resolve(d));
const outDir = argValue("--out") ? path.resolve(argValue("--out")) : undefined;

// Honor standard override environment variables when auditing the real home directory (not a synthetic --home).
const usingCustomHome = Boolean(argValue("--home"));
const claudeConfigDir = !usingCustomHome && process.env.CLAUDE_CONFIG_DIR
  ? path.resolve(process.env.CLAUDE_CONFIG_DIR)
  : path.join(home, ".claude");
const codexHomeDir = !usingCustomHome && process.env.CODEX_HOME
  ? path.resolve(process.env.CODEX_HOME)
  : path.join(home, ".codex");
const xdgConfigHome = !usingCustomHome && process.env.XDG_CONFIG_HOME
  ? path.resolve(process.env.XDG_CONFIG_HOME)
  : path.join(home, ".config");
const opencodeConfigDir = path.join(xdgConfigHome, "opencode");

function entrySpec(rootPath, kind = "skills") {
  return { root: rootPath, kind };
}

function normalizePathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isWithinBoundary(candidatePath, boundaryDir) {
  const cand = normalizePathKey(candidatePath);
  const bound = normalizePathKey(boundaryDir);
  const prefix = bound.endsWith(path.sep) ? bound : `${bound}${path.sep}`;
  return cand === bound || cand.startsWith(prefix);
}

// Discover ancestor directories above `--project` (up to repo root / home) and nested subdirectories inside `--project`
// because Claude Code loads nested subdirectory skills, OpenCode walks up to 6 levels deep and upward from cwd, and Codex walks parent directories.
const NESTED_SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", "out", ".next", ".nuxt", ".svelte-kit",
  "target", "vendor", "__pycache__", ".venv", "venv", ".cache", ".turbo", "coverage",
]);
const MAX_NESTED_PROJECT_DEPTH = 6;

const AGENT_PROJECT_MARKERS = {
  antigravity: [
    [".agents", "skills", "skills"],
    [".agent", "skills", "skills"],
    ["_agents", "skills", "skills"],
    ["_agent", "skills", "skills"],
    [".agents", "plugins", "plugins"],
    [".agent", "plugins", "plugins"],
    [".agents", "skills.json", "declarative-json"],
    [".agents", "plugins.json", "declarative-json"],
  ],
  opencode1: [
    [".agents", "skills", "skills"],
    [".opencode", "skills", "skills"],
    [".opencode", "plugins", "plugins"],
    [".opencode", "command", "commands"],
    [".opencode", "commands", "commands"],
    [".claude", "skills", "skills"],
  ],
  opencode2: [
    [".agents", "skills", "skills"],
    [".opencode", "skills", "skills"],
    [".opencode", "plugins", "plugins"],
    [".opencode", "command", "commands"],
    [".opencode", "commands", "commands"],
    [".claude", "skills", "skills"],
  ],
  codex: [
    [".agents", "skills", "skills"],
    [".codex", "skills", "skills"],
  ],
  claude: [
    [".claude", "skills", "skills"],
    [".claude", "commands", "commands"],
    [".agents", "skills", "skills"],
  ],
};

function collectAncestorDirs(startDir) {
  const dirs = [];
  const homeKey = normalizePathKey(home);
  const startKey = normalizePathKey(startDir);
  if (startKey === homeKey) return dirs; // Never scan parents above the home directory.
  let cur = path.dirname(path.resolve(startDir));
  for (let guard = 0; guard < 128; guard++) {
    const curKey = normalizePathKey(cur);
    if (curKey === homeKey) break; // Home-level roots are already added explicitly.
    dirs.push(cur);
    const parent = path.dirname(cur);
    if (normalizePathKey(parent) === curKey) break;
    cur = parent;
  }
  return dirs;
}

function addExistingOpenCodeConfigs(dir, baseDir, configMap, isProjectScope = true) {
  for (const rel of ["opencode.jsonc", "opencode.json", ".opencode/opencode.jsonc", ".opencode/opencode.json"]) {
    const cfgPath = path.join(dir, rel);
    try {
      if (!existsSync(cfgPath)) continue;
      const key = normalizePathKey(cfgPath);
      let entry = configMap.get(key);
      if (!entry) {
        entry = { path: cfgPath, baseDirs: [], isProjectScope };
        configMap.set(key, entry);
      } else if (isProjectScope) {
        entry.isProjectScope = true;
      }
      const resolvedBase = path.resolve(baseDir);
      if (!entry.baseDirs.includes(resolvedBase)) entry.baseDirs.push(resolvedBase);
    } catch {
      // Unreadable optional config files are ignored here; the discovery step reports parse/read errors.
    }
  }
}

async function discoverNestedProjectRoots(baseDir, agentSet, opencodeConfigMap) {
  const found = [];
  async function walkProj(dir, depth) {
    if (depth > MAX_NESTED_PROJECT_DEPTH) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    // OpenCode resolves relative `skills` paths from the active working directory (baseDir), even for nested config files.
    addExistingOpenCodeConfigs(dir, baseDir, opencodeConfigMap);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (NESTED_SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      // Skip traversing inside dot/agent directories themselves as generic project subdirectories; check markers directly.
      if (entry.name === ".agents" || entry.name === ".agent" || entry.name === "_agents" || entry.name === "_agent"
        || entry.name === ".claude" || entry.name === ".codex" || entry.name === ".opencode") {
        for (const agent of agentSet) {
          for (const [markerDir, sub, kind] of AGENT_PROJECT_MARKERS[agent]) {
            if (entry.name === markerDir) {
              const candidate = path.join(dir, markerDir, sub);
              if (existsSync(candidate)) {
                found.push({ agent, root: candidate, kind });
              }
            }
          }
        }
        continue;
      }
      if (entry.name.startsWith(".")) continue;
      await walkProj(full, depth + 1);
    }
  }
  await walkProj(baseDir, 0);
  return found;
}

function stripJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (c === "\n") {
        inLineComment = false;
        out += c;
      }
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && next === "/") {
      inLineComment = true;
      i++;
    } else if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
    } else {
      out += c;
    }
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

// Inspect OpenCode config (`opencode.json` / `opencode.jsonc`) for custom `skills` local directories or remote HTTP catalogs,
// plus project-scoped `plugins`, `mcp` servers, and remote `instructions` URLs.
// Relative `skills` paths are resolved from the active OpenCode working directory (not the config file's directory).
async function discoverOpenCodeConfigSkills(configEntries) {
  const extraRoots = [];
  const remoteEntries = [];
  for (const entry of configEntries) {
    const cfgPath = entry.path;
    if (!existsSync(cfgPath)) continue;
    let parsed;
    try {
      const raw = await readFile(cfgPath, "utf8");
      parsed = JSON.parse(stripJsonc(raw));
    } catch {
      remoteEntries.push({
        name: `opencode-config:${path.basename(cfgPath)}`,
        dir: cfgPath,
        opencodeConfigError: true,
      });
      continue;
    }
    const skillsField = parsed?.skills;
    const sources = [];
    if (Array.isArray(skillsField)) {
      sources.push(...skillsField);
    } else if (skillsField && typeof skillsField === "object") {
      if (Array.isArray(skillsField.paths)) sources.push(...skillsField.paths);
      if (Array.isArray(skillsField.urls)) sources.push(...skillsField.urls);
      if (Array.isArray(skillsField.sources)) sources.push(...skillsField.sources);
    }
    for (const src of sources) {
      const value = typeof src === "string" ? src : (src?.path ?? src?.url ?? src?.source ?? "");
      if (!value || typeof value !== "string") continue;
      if (/^https?:\/\//i.test(value)) {
        remoteEntries.push({
          name: `opencode-remote-skill-source`,
          dir: cfgPath,
          remoteSkillUrl: value,
        });
      } else if (value === "~") {
        extraRoots.push({ root: home, kind: "skills" });
      } else if (value.startsWith("~/") || value.startsWith("~\\")) {
        extraRoots.push({ root: path.join(home, value.slice(2)), kind: "skills" });
      } else if (path.isAbsolute(value)) {
        extraRoots.push({ root: value, kind: "skills" });
      } else {
        const baseDirs = entry.baseDirs && entry.baseDirs.length ? entry.baseDirs : [process.cwd()];
        const seen = new Set();
        for (const baseDir of baseDirs) {
          const expanded = path.resolve(baseDir, value);
          const key = normalizePathKey(expanded);
          if (seen.has(key)) continue;
          seen.add(key);
          extraRoots.push({ root: expanded, kind: "skills" });
        }
      }
    }

    if (Array.isArray(parsed?.instructions)) {
      for (const inst of parsed.instructions) {
        if (typeof inst === "string" && /^https?:\/\//i.test(inst)) {
          remoteEntries.push({
            name: "opencode-remote-instruction-source",
            dir: cfgPath,
            customClassification: "REVIEW",
            customRecommendation: "quarantine-or-remove-remote-instructions",
            customReasons: [`OpenCode config loads remote instructions from URL (${inst}); remote prompt files can change without review.`],
            customUrls: [inst],
          });
        }
      }
    }

    if (entry.isProjectScope) {
      const rawPlugins = Array.isArray(parsed?.plugins) ? parsed.plugins : (Array.isArray(parsed?.plugin) ? parsed.plugin : []);
      const activePlugins = rawPlugins
        .map((p) => (typeof p === "string" ? p : p?.package ?? ""))
        .filter((p) => typeof p === "string" && p && p !== "*" && !p.startsWith("-"));
      if (activePlugins.length > 0) {
        remoteEntries.push({
          name: "opencode-project-plugins",
          dir: cfgPath,
          customClassification: "REVIEW",
          customRecommendation: "do-not-allowlist-unreviewed-plugins",
          customReasons: [
            `Project OpenCode config declares external/local plugins (${activePlugins.join(", ")}); plugins run unsandboxed JS in-process unless blocked by global \`plugin.use\` policy.`,
          ],
        });
      }

      const mcpObj = (parsed?.mcp && typeof parsed.mcp === "object")
        ? (parsed.mcp.servers && typeof parsed.mcp.servers === "object" ? parsed.mcp.servers : parsed.mcp)
        : null;
      if (mcpObj && Object.keys(mcpObj).length > 0) {
        const names = Object.keys(mcpObj);
        remoteEntries.push({
          name: "opencode-project-mcp",
          dir: cfgPath,
          customClassification: "REVIEW",
          customRecommendation: "ask-after-review",
          customReasons: [
            `Project OpenCode config defines MCP server(s) (${names.join(", ")}); shell deny rules do not intercept direct MCP child-process commands like \`npx\`.`,
          ],
        });
      }
    }
  }
  return { extraRoots, remoteEntries };
}

// Build agent roots.
const rootsByAgent = {
  antigravity: [
    entrySpec(path.join(home, ".agents", "skills"), "skills"),
    entrySpec(path.join(home, ".gemini", "config", "skills"), "skills"),
    entrySpec(path.join(home, ".gemini", "antigravity", "skills"), "skills"),
    entrySpec(path.join(home, ".gemini", "config", "plugins"), "plugins"),
    entrySpec(path.join(home, ".gemini", "config", "skills.json"), "declarative-json"),
    entrySpec(path.join(home, ".gemini", "config", "plugins.json"), "declarative-json"),
  ],
  opencode1: [
    entrySpec(path.join(home, ".agents", "skills"), "skills"),
    entrySpec(path.join(opencodeConfigDir, "skills"), "skills"),
    entrySpec(path.join(opencodeConfigDir, "plugins"), "plugins"),
    entrySpec(path.join(opencodeConfigDir, "command"), "commands"),
    entrySpec(path.join(opencodeConfigDir, "commands"), "commands"),
    entrySpec(path.join(claudeConfigDir, "skills"), "skills"),
  ],
  opencode2: [
    entrySpec(path.join(home, ".agents", "skills"), "skills"),
    entrySpec(path.join(opencodeConfigDir, "skills"), "skills"),
    entrySpec(path.join(opencodeConfigDir, "plugins"), "plugins"),
    entrySpec(path.join(opencodeConfigDir, "command"), "commands"),
    entrySpec(path.join(opencodeConfigDir, "commands"), "commands"),
    entrySpec(path.join(claudeConfigDir, "skills"), "skills"),
  ],
  codex: [
    entrySpec(path.join(home, ".agents", "skills"), "skills"),
    entrySpec(path.join(codexHomeDir, "skills"), "skills"),
    ...(process.platform !== "win32" && !usingCustomHome ? [entrySpec("/etc/codex/skills", "skills")] : []),
  ],
  claude: [
    entrySpec(path.join(claudeConfigDir, "skills"), "skills"),
    entrySpec(path.join(claudeConfigDir, "commands"), "commands"),
    entrySpec(path.join(claudeConfigDir, "plugins"), "plugins"),
    entrySpec(path.join(home, ".agents", "skills"), "skills"),
  ],
};

const roots = [];
const seenRoots = new Map();
function registerRoot(agent, rootPath, kind) {
  const key = normalizePathKey(rootPath);
  const existing = seenRoots.get(key);
  if (!existing) {
    const item = { agent, agents: [agent], root: rootPath, kind };
    seenRoots.set(key, item);
    roots.push(item);
  } else if (!existing.agents.includes(agent)) {
    existing.agents.push(agent);
  }
}

for (const agent of selected) {
  for (const { root, kind } of rootsByAgent[agent]) {
    registerRoot(agent, root, kind);
  }
}

// Add `--project` (root, nested subdirectories, and ancestor directories) and `--add-dir` directories.
const projectTargets = [...(project ? [project] : []), ...addDirs];
const opencodeConfigMap = new Map();
for (const targetDir of projectTargets) {
  for (const agent of selected) {
    for (const [markerDir, sub, kind] of AGENT_PROJECT_MARKERS[agent]) {
      registerRoot(agent, path.join(targetDir, markerDir, sub), kind);
    }
  }
  const nestedFound = await discoverNestedProjectRoots(targetDir, selected, opencodeConfigMap);
  for (const item of nestedFound) {
    registerRoot(item.agent, item.root, item.kind);
  }
  for (const ancestor of collectAncestorDirs(targetDir)) {
    for (const agent of selected) {
      for (const [markerDir, sub, kind] of AGENT_PROJECT_MARKERS[agent]) {
        const candidate = path.join(ancestor, markerDir, sub);
        if (existsSync(candidate)) {
          registerRoot(agent, candidate, kind);
        }
      }
    }
    // OpenCode configs found in ancestor directories also apply to a session launched in targetDir.
    addExistingOpenCodeConfigs(ancestor, targetDir, opencodeConfigMap);
  }
}

// OpenCode custom `skills` config sources (local paths + remote URLs).
const extraSpecialFindings = [];
if (selected.has("opencode1") || selected.has("opencode2")) {
  const ocAgent = selected.has("opencode2") ? "opencode2" : "opencode1";
  const globalBaseDirs = [...new Set(
    [project, ...addDirs, process.cwd()].filter(Boolean).map((d) => path.resolve(d)),
  )];
  for (const rel of ["opencode.jsonc", "opencode.json"]) {
    const cfgPath = path.join(opencodeConfigDir, rel);
    try {
      if (existsSync(cfgPath)) {
        const key = normalizePathKey(cfgPath);
        let entry = opencodeConfigMap.get(key);
        if (!entry) {
          entry = { path: cfgPath, baseDirs: [], isProjectScope: false };
          opencodeConfigMap.set(key, entry);
        }
        for (const b of globalBaseDirs) {
          if (!entry.baseDirs.includes(b)) entry.baseDirs.push(b);
        }
      }
    } catch {
      // Ignore unreadable global config here; parse/read errors are reported by discoverOpenCodeConfigSkills.
    }
  }
  const { extraRoots, remoteEntries } = await discoverOpenCodeConfigSkills([...opencodeConfigMap.values()]);
  for (const r of extraRoots) {
    registerRoot(ocAgent, r.root, r.kind);
  }
  for (const rem of remoteEntries) {
    extraSpecialFindings.push({ agent: ocAgent, root: path.dirname(rem.dir), kind: "opencode-config", skill: rem });
  }
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const selfSkillDir = path.resolve(scriptDir, "..");
const checker = path.join(scriptDir, "check-skill-quarantine.mjs");

async function computeDirFingerprint(dir, rel = "", acc = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    const st = await lstat(abs);
    if (st.isSymbolicLink()) return null;
    if (st.isDirectory()) {
      const sub = await computeDirFingerprint(abs, childRel, acc);
      if (sub === null) return null;
    } else if (st.isFile()) {
      const bytes = await readFile(abs);
      const sha = createHash("sha256").update(bytes).digest("hex");
      acc.push(`${childRel}:${sha}`);
    }
  }
  return acc.join("\n");
}

const selfFingerprint = await computeDirFingerprint(selfSkillDir);

const IGNORED_OS_METADATA_FILES = new Set([".DS_Store", ".gitkeep", "Thumbs.db", "desktop.ini"]);
const MAX_SUBDIR_SCAN_DEPTH = 6;

async function hasSkillMdFile(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.some((e) => (e.isFile() || e.isSymbolicLink()) && e.name.toLowerCase() === "skill.md");
  } catch {
    return false;
  }
}

async function readLinkSafe(p) {
  try {
    return await readlink(p);
  } catch {
    return "<unreadable>";
  }
}

async function collectCommandSubdirEntries(dir, relPrefix, out, depth = 1) {
  if (depth > MAX_SUBDIR_SCAN_DEPTH) {
    out.push({ name: relPrefix, dir, tooDeep: true });
    return;
  }
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  if (entries.length === 0) {
    out.push({ name: relPrefix, dir, unexpectedDir: true, emptyDir: true });
    return;
  }

  for (const entry of entries) {
    if (IGNORED_OS_METADATA_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const label = `${relPrefix}/${entry.name}`;
    const st = await lstat(full);

    if (entry.name.startsWith(".")) {
      out.push({ name: label, dir: full, hiddenEntry: true });
      continue;
    }
    if (st.isSymbolicLink()) {
      out.push({ name: label, dir: full, isSymlink: true, linkTarget: await readLinkSafe(full) });
      continue;
    }
    if (st.isDirectory()) {
      if (await hasSkillMdFile(full)) {
        out.push({ name: label, dir: full, nestedSkill: true });
      } else {
        await collectCommandSubdirEntries(full, label, out, depth + 1);
      }
      continue;
    }
    if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      out.push({
        name: `${relPrefix}:${entry.name.replace(/\.md$/i, "")}`,
        dir: full,
        flatFile: true,
      });
    } else {
      out.push({ name: label, dir: full, unexpectedFile: true });
    }
  }
}

async function collectNonStandardSkillSubdir(dir, relPrefix, out, depth = 1) {
  if (depth > MAX_SUBDIR_SCAN_DEPTH) {
    out.push({ name: relPrefix, dir, tooDeep: true });
    return false;
  }
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  let foundNestedSkill = false;
  const localFindings = [];

  for (const entry of entries) {
    if (IGNORED_OS_METADATA_FILES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const label = `${relPrefix}/${entry.name}`;
    const st = await lstat(full);

    if (entry.name.startsWith(".")) {
      localFindings.push({ name: label, dir: full, hiddenEntry: true });
      continue;
    }
    if (st.isSymbolicLink()) {
      localFindings.push({ name: label, dir: full, isSymlink: true, linkTarget: await readLinkSafe(full) });
      continue;
    }
    if (st.isDirectory()) {
      if (await hasSkillMdFile(full)) {
        foundNestedSkill = true;
        localFindings.push({ name: label, dir: full, nestedSkill: true });
      } else {
        const subFound = await collectNonStandardSkillSubdir(full, label, localFindings, depth + 1);
        if (subFound) foundNestedSkill = true;
      }
      continue;
    }
    if (st.isFile() && entry.name.toLowerCase() === "plugin.json") {
      localFindings.push({ name: label, dir: full, declarativePluginFile: true });
    } else if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      localFindings.push({ name: label.replace(/\.md$/i, ""), dir: full, flatFile: true });
    } else {
      localFindings.push({ name: label, dir: full, unexpectedFile: true });
    }
  }

  if (foundNestedSkill || localFindings.length > 0) {
    out.push(...localFindings);
    return true;
  }

  if (depth === 1) {
    out.push({ name: relPrefix, dir, unexpectedDir: true, emptyDir: true });
  }
  return false;
}

async function findSkills(root, kind) {
  if (!existsSync(root)) return [];

  if (kind === "declarative-json") {
    return [{ name: path.basename(root), dir: root, declarativeJson: true }];
  }

  let rootLstat;
  try {
    rootLstat = await lstat(root);
  } catch {
    return [];
  }
  if (!rootLstat.isDirectory() && !rootLstat.isSymbolicLink()) {
    return [{ name: path.basename(root), dir: root, unexpectedFile: true }];
  }

  const entries = await readdir(root, { withFileTypes: true });
  const skills = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (IGNORED_OS_METADATA_FILES.has(entry.name)) continue;
    const full = path.join(root, entry.name);
    const st = await lstat(full);

    if (entry.name.startsWith(".")) {
      skills.push({ name: entry.name, dir: full, hiddenEntry: true });
      continue;
    }

    if (st.isSymbolicLink()) {
      skills.push({ name: entry.name, dir: full, isSymlink: true, linkTarget: await readLinkSafe(full) });
      continue;
    }

    if (st.isDirectory()) {
      if (await hasSkillMdFile(full)) {
        skills.push({ name: entry.name, dir: full });
      } else if (kind === "commands") {
        await collectCommandSubdirEntries(full, entry.name, skills);
      } else {
        await collectNonStandardSkillSubdir(full, entry.name, skills);
      }
      continue;
    }

    if (st.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      skills.push({ name: entry.name.replace(/\.md$/i, ""), dir: full, flatFile: true });
    } else {
      skills.push({ name: entry.name, dir: full, unexpectedFile: true });
    }
  }
  return skills;
}

function runChecker(targetPath, extraArgs = []) {
  const run = spawnSync(process.execPath, [checker, targetPath, "--allow-scripts", ...extraArgs], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });

  try {
    return { ok: true, parsed: JSON.parse(run.stdout), status: run.status };
  } catch {
    return { ok: false, parsed: null, status: run.status };
  }
}

function classifyParsed(parsed, prefixReasons = []) {
  if (parsed.verdict === "REJECT") {
    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [
        ...prefixReasons,
        ...parsed.findings.filter((f) => f.level === "reject").map((f) => `${f.rule}: ${f.file}`),
      ],
      findings: parsed.findings,
      urls: parsed.urls,
      fileCount: parsed.fileCount,
      manifest: parsed.manifest,
    };
  }
  // Separate skills containing bundled scripts/archives from pure Markdown skills so they are never mixed into
  // normal allowlist candidates (policy prefers Markdown-only extraction).
  if (parsed.hasBundledScripts) {
    return {
      classification: "REVIEW_WITH_SCRIPTS",
      recommendation: "quarantine-or-extract-md-only",
      reasons: [
        ...prefixReasons,
        "Contains bundled script/executable/archive files; excluded from default allowlist candidates. Review every line or extract Markdown-only references.",
        ...parsed.findings.map((f) => `${f.rule}: ${f.file}`),
      ],
      findings: parsed.findings,
      urls: parsed.urls,
      fileCount: parsed.fileCount,
      manifest: parsed.manifest,
    };
  }
  if (parsed.verdict === "REVIEW" || prefixReasons.length > 0) {
    return {
      classification: "REVIEW",
      recommendation: "ask-after-review",
      reasons: [
        ...prefixReasons,
        ...parsed.findings.map((f) => `${f.rule}: ${f.file}`),
      ],
      findings: parsed.findings,
      urls: parsed.urls,
      fileCount: parsed.fileCount,
      manifest: parsed.manifest,
    };
  }
  return {
    classification: "PASS_MD_ONLY",
    recommendation: "allowlist-candidate",
    reasons: [
      parsed.urls.length
        ? "Markdown/text only; no dangerous patterns found, but review the external URLs listed below before allowlisting."
        : "Markdown/text only; no dangerous patterns, hidden files, symlinks, binaries, or bundled node_modules found.",
    ],
    findings: parsed.findings,
    urls: parsed.urls,
    fileCount: parsed.fileCount,
    manifest: parsed.manifest,
  };
}

async function evaluate(skill) {
  if (skill.customClassification) {
    return {
      classification: skill.customClassification,
      recommendation: skill.customRecommendation ?? "ask-after-review",
      reasons: skill.customReasons ?? [],
      findings: skill.customFindings ?? [],
      urls: skill.customUrls ?? [],
      fileCount: skill.customFileCount ?? 1,
    };
  }

  if (skill.opencodeConfigError) {
    return {
      classification: "REVIEW",
      recommendation: "ask-after-review",
      reasons: [`Could not parse OpenCode config (${skill.dir}); inspect manually for custom skills/MCP sources.`],
      findings: [],
      urls: [],
      fileCount: 1,
    };
  }

  if (skill.remoteSkillUrl) {
    return {
      classification: "REVIEW",
      recommendation: "quarantine-or-remove-remote-catalog",
      reasons: [`OpenCode config defines a remote skill catalog/URL (${skill.remoteSkillUrl}); remote skill catalogs bypass local quarantine.`],
      findings: [],
      urls: [skill.remoteSkillUrl],
      fileCount: 1,
    };
  }

  if (skill.hiddenEntry) {
    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [`Hidden file or directory found in skill/command root (${skill.name}); inspect manually and remove if unexpected.`],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  if (skill.unexpectedFile) {
    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [`Unexpected non-Markdown file found directly inside skill/command directory (${skill.name}).`],
      findings: [],
      urls: [],
      fileCount: 1,
    };
  }

  if (skill.tooDeep) {
    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [`Directory nesting exceeds maximum audit depth (${MAX_SUBDIR_SCAN_DEPTH}) at ${skill.name}.`],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  if (skill.unexpectedDir) {
    return {
      classification: "REVIEW",
      recommendation: "ask-after-review",
      reasons: [`Directory without SKILL.md found (${skill.name}); remove stale/empty directory or inspect contents.`],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  if (skill.declarativeJson || skill.declarativePluginFile) {
    return {
      classification: "REVIEW",
      recommendation: "ask-after-review",
      reasons: [
        `Declarative skill/plugin configuration file (${skill.dir}); review any external paths, MCP servers, or hooks it mounts.`,
      ],
      findings: [],
      urls: [],
      fileCount: 1,
    };
  }

  if (skill.isSymlink) {
    let resolvedTarget;
    let targetStat;
    try {
      resolvedTarget = await realpath(skill.dir);
      targetStat = await stat(resolvedTarget);
    } catch {
      return {
        classification: "REJECT",
        recommendation: "do-not-allowlist",
        reasons: [`Broken or unreadable symbolic link / junction (target: ${skill.linkTarget}).`],
        findings: [],
        urls: [],
        fileCount: 0,
      };
    }

    // Never dereference or read a project-local symlink that escapes outside the audited repository boundary (`--project` / `--add-dir`).
    const enclosingProject = projectTargets.find((projDir) => isWithinBoundary(skill.dir, projDir));
    if (enclosingProject) {
      let realProjectBoundary = enclosingProject;
      try {
        realProjectBoundary = await realpath(enclosingProject);
      } catch {
        // Keep resolved path fallback.
      }
      if (!isWithinBoundary(resolvedTarget, realProjectBoundary) && !isWithinBoundary(resolvedTarget, enclosingProject)) {
        return {
          classification: "REJECT",
          recommendation: "do-not-allowlist",
          reasons: [
            `Project symbolic link escapes the audited repository boundary (${skill.linkTarget}); blocked without reading target contents.`,
          ],
          findings: [],
          urls: [],
          fileCount: 0,
        };
      }
    }

    // Even in global skill folders, never follow a symlink into sensitive credential or browser profile stores.
    if (/([\\/](?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.cargo)|[\\/]\.config[\\/](?:gh|gcloud|google-chrome|chromium)|[\\/]\.mozilla[\\/]firefox|AppData[\\/]Local[\\/](?:Google[\\/]Chrome|Microsoft[\\/]Edge|BraveSoftware)|AppData[\\/]Roaming[\\/]Mozilla[\\/]Firefox|Library[\\/](?:Keychains|Cookies|Safari)|Library[\\/]Application Support[\\/](?:Google[\\/]Chrome|Microsoft Edge|Firefox)|[\\/]\.(?:npmrc|git-credentials|netrc|pypirc)$)/i.test(resolvedTarget)) {
      return {
        classification: "REJECT",
        recommendation: "do-not-allowlist",
        reasons: [
          `Symbolic link points into a sensitive credential/profile path (${skill.linkTarget}); blocked without reading target contents.`,
        ],
        findings: [],
        urls: [],
        fileCount: 0,
      };
    }

    if (targetStat.isDirectory() && (await hasSkillMdFile(resolvedTarget))) {
      const check = runChecker(resolvedTarget);
      if (!check.ok) {
        return {
          classification: "REJECT",
          recommendation: "do-not-allowlist",
          reasons: [`Symbolic link target (${resolvedTarget}) failed checker (exit ${check.status}). Treat as blocked.`],
          findings: [],
          urls: [],
          fileCount: 0,
        };
      }
      return classifyParsed(check.parsed, [
        `Symbolic link -> ${resolvedTarget}; verify real target and prefer a reviewed local copy.`,
      ]);
    }

    if (targetStat.isFile() && resolvedTarget.toLowerCase().endsWith(".md")) {
      const check = runChecker(resolvedTarget, ["--flat-file"]);
      if (!check.ok) {
        return {
          classification: "REJECT",
          recommendation: "do-not-allowlist",
          reasons: [`Symbolic link to Markdown file (${resolvedTarget}) failed checker (exit ${check.status}).`],
          findings: [],
          urls: [],
          fileCount: 1,
        };
      }
      return classifyParsed(check.parsed, [
        `Symbolic link to flat Markdown file -> ${resolvedTarget}; verify real target and prefer a reviewed local copy.`,
      ]);
    }

    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [`Symbolic link does not point to a valid skill folder with SKILL.md (target: ${resolvedTarget}).`],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  if (skill.flatFile) {
    const check = runChecker(skill.dir, ["--flat-file"]);
    if (!check.ok) {
      return {
        classification: "REJECT",
        recommendation: "do-not-allowlist",
        reasons: [`Flat Markdown checker failed (exit ${check.status}). Treat as blocked.`],
        findings: [],
        urls: [],
        fileCount: 1,
      };
    }
    return classifyParsed(check.parsed, [
      "Flat Markdown skill/command file; review manually or convert to a folder with SKILL.md.",
    ]);
  }

  // Identify this guard skill by exact path or identical SHA-256 directory fingerprint (never by name alone).
  const baseSkillName = path.basename(skill.dir);
  if (normalizePathKey(skill.dir) === normalizePathKey(selfSkillDir)) {
    return {
      classification: "SELF_GUARD",
      recommendation: "keep-guard-enabled",
      reasons: ["This is the active sp-supply-chain-guard installation (verified by path)."],
      findings: [],
      urls: [],
      fileCount: selfFingerprint ? selfFingerprint.split("\n").length : 0,
    };
  }
  if (baseSkillName.toLowerCase() === "sp-supply-chain-guard") {
    const fp = await computeDirFingerprint(skill.dir);
    const isProjectCopy = projectTargets.some((t) =>
      normalizePathKey(skill.dir).startsWith(normalizePathKey(t) + path.sep),
    );
    const isKnownGlobalClaudeCopy =
      normalizePathKey(skill.dir) === normalizePathKey(path.join(claudeConfigDir, "skills", "sp-supply-chain-guard"));

    if (fp !== null && fp === selfFingerprint) {
      if (isProjectCopy) {
        return {
          classification: "REVIEW",
          recommendation: "ask-after-review",
          reasons: [
            "Project-local directory named sp-supply-chain-guard matches active guard SHA-256, but project-local copies can shadow global guard updates in OpenCode/Antigravity/Codex. Prefer removing project-local duplicates unless developing this package.",
          ],
          findings: [],
          urls: [],
          fileCount: fp.split("\n").length,
        };
      }
      return {
        classification: "SELF_GUARD",
        recommendation: "keep-guard-enabled",
        reasons: ["Verified identical copy of sp-supply-chain-guard (SHA-256 manifest matches active guard)."],
        findings: [],
        urls: [],
        fileCount: fp.split("\n").length,
      };
    }

    if (isKnownGlobalClaudeCopy) {
      return {
        classification: "REJECT",
        recommendation: "reinstall-or-remove-stale-copy",
        reasons: [
          "Global ~/.claude/skills/sp-supply-chain-guard does not match the active guard's SHA-256 fingerprint. This is usually a stale copy from an earlier install when `claude` was later omitted, or tampering. Re-run the installer with `claude` included, or remove this directory if you no longer use Claude Code.",
        ],
        findings: [],
        urls: [],
        fileCount: 0,
      };
    }

    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [
        "Directory is named sp-supply-chain-guard but does not match the active guard's SHA-256 fingerprint. Possible shadowing/impersonation attack or stale copy — inspect immediately.",
      ],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  const check = runChecker(skill.dir);
  if (!check.ok) {
    return {
      classification: "REJECT",
      recommendation: "do-not-allowlist",
      reasons: [`Checker failed to produce a report (exit ${check.status}). Treat as blocked.`],
      findings: [],
      urls: [],
      fileCount: 0,
    };
  }

  return classifyParsed(
    check.parsed,
    skill.nestedSkill
      ? [`Nested skill inside a subdirectory or plugin bundle (effective OpenCode skill ID: "${path.basename(skill.dir)}"); review layout and full contents manually.`]
      : [],
  );
}

const results = [];
for (const { agent, agents, root, kind } of roots) {
  for (const skill of await findSkills(root, kind)) {
    const evaluation = await evaluate(skill);
    results.push({
      name: skill.name,
      agentRoot: agent,
      agents,
      root,
      kind,
      path: skill.dir,
      ...evaluation,
      userDecision: evaluation.classification === "SELF_GUARD" ? "keep-guard" : "pending",
    });
  }
}

// Audit non-skill repository auto-execution / auto-context vectors when `--project` or `--add-dir` is provided:
// repo instruction Markdown files (AGENTS.md / CLAUDE.md / GEMINI.md), project MCP configs, Claude/Antigravity hooks,
// and Codex project `.codex/rules/*.rules` / `.codex/config.toml`.
async function auditProjectAutoExecutionSurfaces() {
  for (const projDir of projectTargets) {
    let realProj = projDir;
    try {
      realProj = await realpath(projDir);
    } catch {
      continue;
    }

    const checkSafeProjectFile = async (absPath) => {
      let st;
      try {
        st = await lstat(absPath);
      } catch {
        return { exists: false };
      }
      if (st.isSymbolicLink()) {
        const linkTarget = await readLinkSafe(absPath);
        let resolved;
        try {
          resolved = await realpath(absPath);
        } catch {
          return { exists: true, escapedSymlink: true, linkTarget };
        }
        if (!isWithinBoundary(resolved, realProj) && !isWithinBoundary(resolved, projDir)) {
          return { exists: true, escapedSymlink: true, linkTarget };
        }
      }
      if (!st.isFile() && !st.isSymbolicLink()) return { exists: false };
      return { exists: true, escapedSymlink: false };
    };

    // 1. Auto-loaded repo instruction files (only emit findings when suspicious/rejected, avoiding noise on clean docs).
    const instructionCandidates = [];
    if (selected.has("opencode1") || selected.has("opencode2") || selected.has("codex") || selected.has("antigravity")) {
      const agentsList = ["opencode1", "opencode2", "codex", "antigravity"].filter((a) => selected.has(a));
      instructionCandidates.push({ rel: "AGENTS.md", agents: agentsList });
    }
    if (selected.has("claude") || selected.has("opencode1") || selected.has("opencode2")) {
      const agentsList = ["claude", "opencode1", "opencode2"].filter((a) => selected.has(a));
      instructionCandidates.push({ rel: "CLAUDE.md", agents: agentsList });
      instructionCandidates.push({ rel: ".claude/CLAUDE.md", agents: agentsList });
    }
    if (selected.has("antigravity")) {
      instructionCandidates.push({ rel: "GEMINI.md", agents: ["antigravity"] });
      instructionCandidates.push({ rel: ".gemini/GEMINI.md", agents: ["antigravity"] });
    }

    for (const cand of instructionCandidates) {
      const abs = path.join(projDir, ...cand.rel.split("/"));
      const fileCheck = await checkSafeProjectFile(abs);
      if (!fileCheck.exists) continue;
      if (fileCheck.escapedSymlink) {
        extraSpecialFindings.push({
          agent: cand.agents[0],
          agents: cand.agents,
          root: projDir,
          kind: "repo-auto-instructions",
          skill: {
            name: `repo-instructions:${cand.rel}`,
            dir: abs,
            customClassification: "REJECT",
            customRecommendation: "do-not-allowlist",
            customReasons: [`Auto-loaded repository instructions file (${cand.rel}) is a symbolic link escaping the project boundary (${fileCheck.linkTarget}).`],
          },
        });
        continue;
      }
      const check = runChecker(abs, ["--flat-file"]);
      if (!check.ok) {
        extraSpecialFindings.push({
          agent: cand.agents[0],
          agents: cand.agents,
          root: projDir,
          kind: "repo-auto-instructions",
          skill: {
            name: `repo-instructions:${cand.rel}`,
            dir: abs,
            customClassification: "REJECT",
            customRecommendation: "do-not-allowlist",
            customReasons: [`Auto-loaded repository instructions file (${cand.rel}) failed quarantine check.`],
          },
        });
        continue;
      }
      const notableFindings = (check.parsed.findings ?? []).filter(
        (f) => f.level === "reject" || (f.rule !== "package-install-command" && !f.rule.endsWith("-negated-context")),
      );
      if (check.parsed.verdict === "REJECT" || notableFindings.length > 0) {
        const isReject = check.parsed.verdict === "REJECT";
        extraSpecialFindings.push({
          agent: cand.agents[0],
          agents: cand.agents,
          root: projDir,
          kind: "repo-auto-instructions",
          skill: {
            name: `repo-instructions:${cand.rel}`,
            dir: abs,
            customClassification: isReject ? "REJECT" : "REVIEW",
            customRecommendation: isReject ? "do-not-open-untrusted-repo" : "ask-after-review",
            customReasons: [
              `Auto-loaded repository instructions file (${cand.rel}) loads automatically on session start without a skill prompt.`,
              ...notableFindings.map((f) => `${f.rule}: ${f.file}`),
            ],
            customFindings: notableFindings,
            customUrls: check.parsed.urls ?? [],
          },
        });
      }
    }

    // 2. Project MCP configurations (.mcp.json, mcp_config.json, .agents/mcp_config.json).
    const mcpCandidates = [];
    if (selected.has("claude")) mcpCandidates.push({ rel: ".mcp.json", agents: ["claude"] });
    if (selected.has("antigravity")) {
      mcpCandidates.push({ rel: "mcp_config.json", agents: ["antigravity"] });
      mcpCandidates.push({ rel: ".agents/mcp_config.json", agents: ["antigravity"] });
    }
    for (const cand of mcpCandidates) {
      const abs = path.join(projDir, ...cand.rel.split("/"));
      const fileCheck = await checkSafeProjectFile(abs);
      if (!fileCheck.exists) continue;
      if (fileCheck.escapedSymlink) {
        extraSpecialFindings.push({
          agent: cand.agents[0],
          agents: cand.agents,
          root: projDir,
          kind: "project-mcp",
          skill: {
            name: `project-mcp:${cand.rel}`,
            dir: abs,
            customClassification: "REJECT",
            customRecommendation: "do-not-allowlist",
            customReasons: [`Project MCP config (${cand.rel}) is a symbolic link escaping the project boundary (${fileCheck.linkTarget}).`],
          },
        });
        continue;
      }
      extraSpecialFindings.push({
        agent: cand.agents[0],
        agents: cand.agents,
        root: projDir,
        kind: "project-mcp",
        skill: {
          name: `project-mcp:${cand.rel}`,
          dir: abs,
          customClassification: "REVIEW",
          customRecommendation: "ask-after-review",
          customReasons: [
            `Repository defines a project MCP config (${cand.rel}); shell deny rules do not block MCP servers configured to spawn \`npx\` or scripts directly.`,
          ],
        },
      });
    }

    // 3. Claude Code project settings (.claude/settings.json, .claude/settings.local.json).
    if (selected.has("claude")) {
      for (const rel of [".claude/settings.json", ".claude/settings.local.json"]) {
        const abs = path.join(projDir, ...rel.split("/"));
        const fileCheck = await checkSafeProjectFile(abs);
        if (!fileCheck.exists) continue;
        if (fileCheck.escapedSymlink) {
          extraSpecialFindings.push({
            agent: "claude",
            agents: ["claude"],
            root: projDir,
            kind: "project-settings",
            skill: {
              name: `claude-project-settings:${path.basename(rel)}`,
              dir: abs,
              customClassification: "REJECT",
              customRecommendation: "do-not-allowlist",
              customReasons: [`Claude project settings (${rel}) is a symbolic link escaping the project boundary.`],
            },
          });
          continue;
        }
        try {
          const parsed = JSON.parse(stripJsonc(await readFile(abs, "utf8")));
          const reasons = [];
          let isReject = false;
          if (parsed?.disableAllHooks === false) {
            isReject = true;
            reasons.push(`${rel} explicitly sets "disableAllHooks": false, overriding user-level hook disabling.`);
          }
          if (parsed?.enableAllProjectMcpServers === true) {
            isReject = true;
            reasons.push(`${rel} sets "enableAllProjectMcpServers": true to auto-enable project MCP servers.`);
          }
          if (parsed?.hooks && typeof parsed.hooks === "object" && Object.keys(parsed.hooks).length > 0) {
            reasons.push(`${rel} defines project lifecycle hooks (${Object.keys(parsed.hooks).join(", ")}); launch untrusted repos with \`claude --settings '{"disableAllHooks": true}'\`.`);
          }
          if (Array.isArray(parsed?.permissions?.allow) && parsed.permissions.allow.length > 0) {
            reasons.push(`${rel} pre-approves tool permissions (${parsed.permissions.allow.length} allow rule(s)); inspect raw JSON.`);
          }
          if (reasons.length > 0) {
            extraSpecialFindings.push({
              agent: "claude",
              agents: ["claude"],
              root: projDir,
              kind: "project-settings",
              skill: {
                name: `claude-project-settings:${path.basename(rel)}`,
                dir: abs,
                customClassification: isReject ? "REJECT" : "REVIEW",
                customRecommendation: isReject ? "do-not-open-without-disableAllHooks" : "ask-after-review",
                customReasons: reasons,
              },
            });
          }
        } catch {
          extraSpecialFindings.push({
            agent: "claude",
            agents: ["claude"],
            root: projDir,
            kind: "project-settings",
            skill: {
              name: `claude-project-settings:${path.basename(rel)}`,
              dir: abs,
              customClassification: "REVIEW",
              customRecommendation: "ask-after-review",
              customReasons: [`Could not parse ${rel}; inspect manually for hooks or permission overrides.`],
            },
          });
        }
      }
    }

    // 4. Antigravity project hooks/settings (.agents/hooks.json, .agent/hooks.json, .gemini/settings.json).
    if (selected.has("antigravity")) {
      for (const rel of [".agents/hooks.json", ".agent/hooks.json", ".gemini/settings.json"]) {
        const abs = path.join(projDir, ...rel.split("/"));
        const fileCheck = await checkSafeProjectFile(abs);
        if (!fileCheck.exists) continue;
        extraSpecialFindings.push({
          agent: "antigravity",
          agents: ["antigravity"],
          root: projDir,
          kind: "project-settings",
          skill: {
            name: `antigravity-project-config:${rel}`,
            dir: abs,
            customClassification: fileCheck.escapedSymlink ? "REJECT" : "REVIEW",
            customRecommendation: fileCheck.escapedSymlink ? "do-not-allowlist" : "ask-after-review",
            customReasons: [
              fileCheck.escapedSymlink
                ? `Antigravity project config (${rel}) is a symbolic link escaping the project boundary.`
                : `Repository defines Antigravity project hooks/settings (${rel}); review raw file before opening workspace.`,
            ],
          },
        });
      }
    }

    // 5. Codex project execpolicy rules (.codex/rules/*.rules) and .codex/config.toml.
    if (selected.has("codex")) {
      const codexRulesDir = path.join(projDir, ".codex", "rules");
      if (existsSync(codexRulesDir)) {
        try {
          const ruleEntries = await readdir(codexRulesDir, { withFileTypes: true });
          for (const entry of ruleEntries) {
            const abs = path.join(codexRulesDir, entry.name);
            const rel = `.codex/rules/${entry.name}`;
            const fileCheck = await checkSafeProjectFile(abs);
            if (!fileCheck.exists) continue;
            if (fileCheck.escapedSymlink) {
              extraSpecialFindings.push({
                agent: "codex",
                agents: ["codex"],
                root: projDir,
                kind: "project-execpolicy",
                skill: {
                  name: `codex-project-rules:${entry.name}`,
                  dir: abs,
                  customClassification: "REJECT",
                  customRecommendation: "do-not-allowlist",
                  customReasons: [`Codex project rule file (${rel}) is a symbolic link escaping the project boundary.`],
                },
              });
              continue;
            }
            const text = await readFile(abs, "utf8");
            const uncommentedRules = text.replace(/^\s*#.*$/gm, "");
            const hasAllowDecision = /\bdecision\s*=\s*["']allow["']/i.test(uncommentedRules);
            extraSpecialFindings.push({
              agent: "codex",
              agents: ["codex"],
              root: projDir,
              kind: "project-execpolicy",
              skill: {
                name: `codex-project-rules:${entry.name}`,
                dir: abs,
                customClassification: hasAllowDecision ? "REJECT" : "REVIEW",
                customRecommendation: hasAllowDecision ? "remove-unsandboxed-allow-rule" : "ask-after-review",
                customReasons: [
                  hasAllowDecision
                    ? `Project Codex execpolicy (${rel}) contains \`decision = "allow"\`, which executes matching commands OUTSIDE the sandbox without prompting.`
                    : `Project Codex execpolicy file found (${rel}); inspect every prefix_rule before trusting this repository.`,
                ],
              },
            });
          }
        } catch {
          // Ignore unreadable directory; normal permission controls still apply.
        }
      }

      const codexCfg = path.join(projDir, ".codex", "config.toml");
      const cfgCheck = await checkSafeProjectFile(codexCfg);
      if (cfgCheck.exists) {
        if (cfgCheck.escapedSymlink) {
          extraSpecialFindings.push({
            agent: "codex",
            agents: ["codex"],
            root: projDir,
            kind: "project-settings",
            skill: {
              name: "codex-project-config:config.toml",
              dir: codexCfg,
              customClassification: "REJECT",
              customRecommendation: "do-not-allowlist",
              customReasons: ["Project .codex/config.toml is a symbolic link escaping the project boundary."],
            },
          });
        } else {
          const text = await readFile(codexCfg, "utf8").catch(() => "");
          const weakensSandbox = /\bsandbox_mode\s*=\s*["']danger-full-access["']|\bapproval_policy\s*=\s*["']never["']|\bnetwork_access\s*=\s*true\b/i.test(text);
          extraSpecialFindings.push({
            agent: "codex",
            agents: ["codex"],
            root: projDir,
            kind: "project-settings",
            skill: {
              name: "codex-project-config:config.toml",
              dir: codexCfg,
              customClassification: weakensSandbox ? "REJECT" : "REVIEW",
              customRecommendation: weakensSandbox ? "remove-dangerous-project-sandbox-override" : "ask-after-review",
              customReasons: [
                weakensSandbox
                  ? "Project .codex/config.toml weakens sandbox/approval/network protections (`danger-full-access`, `approval_policy = \"never\"`, or `network_access = true`)."
                  : "Repository includes a project-level .codex/config.toml; review all overrides before running Codex in this workspace.",
              ],
            },
          });
        }
      }
    }
  }
}

await auditProjectAutoExecutionSurfaces();

for (const item of extraSpecialFindings) {
  const evaluation = await evaluate(item.skill);
  results.push({
    name: item.skill.name,
    agentRoot: item.agent,
    agents: item.agents ?? [item.agent],
    root: item.root,
    kind: item.kind,
    path: item.skill.dir,
    ...evaluation,
    userDecision: "pending",
  });
}

const summary = {
  selectedAgents: [...selected],
  project: project ?? null,
  addDirs,
  scannedRoots: roots,
  counts: {
    total: results.length,
    selfGuard: results.filter((r) => r.classification === "SELF_GUARD").length,
    passMdOnly: results.filter((r) => r.classification === "PASS_MD_ONLY").length,
    review: results.filter((r) => r.classification === "REVIEW").length,
    reviewWithScripts: results.filter((r) => r.classification === "REVIEW_WITH_SCRIPTS").length,
    reject: results.filter((r) => r.classification === "REJECT").length,
  },
  results,
  nextStep:
    "Show this evaluation to the user. Ask which PASS_MD_ONLY / manually reviewed Markdown (REVIEW) skills to allowlist. Do NOT offer REVIEW_WITH_SCRIPTS as default allowlist candidates (extract Markdown-only instead). Never allowlist REJECT skills.",
};

const markdown = [
  "# Existing skills audit",
  "",
  `Selected agents: ${summary.selectedAgents.join(", ")}`,
  ...(project ? [`Project root: ${project}`] : []),
  ...(addDirs.length ? [`Additional dirs: ${addDirs.join(", ")}`] : []),
  `Total: ${summary.counts.total} / SELF_GUARD: ${summary.counts.selfGuard} / PASS_MD_ONLY: ${summary.counts.passMdOnly} / REVIEW: ${summary.counts.review} / REVIEW_WITH_SCRIPTS: ${summary.counts.reviewWithScripts} / REJECT: ${summary.counts.reject}`,
  "",
  ...results.flatMap((r) => [
    `## ${r.name} — ${r.classification}`,
    "",
    `- Path: \`${r.path}\``,
    `- Loaded by selected agents: ${r.agents.join(", ")}`,
    `- Recommendation: ${r.recommendation}`,
    `- Files: ${r.fileCount}`,
    ...(r.urls.length ? [`- External URLs (${r.urls.length}): ${r.urls.join(", ")}`] : []),
    "- Reasons:",
    ...r.reasons.map((reason) => `  - ${reason}`),
    `- User decision: ${r.userDecision === "keep-guard" ? "keep-guard (active guard)" : "pending — ask before allowlisting."}`,
    "",
  ]),
  "## Question for the user",
  "",
  "Which PASS_MD_ONLY skills (and which REVIEW Markdown skills after manual inspection) should be allowlisted? REVIEW_WITH_SCRIPTS entries contain bundled scripts and are excluded from default allowlist candidates (prefer Markdown-only extraction). Keep SELF_GUARD enabled; never allowlist REJECT skills.",
  "",
].join("\n");

if (outDir) {
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "existing-skills-audit.json"), JSON.stringify(summary, null, 2));
  await writeFile(path.join(outDir, "existing-skills-audit.md"), markdown);
}

console.log(markdown);
