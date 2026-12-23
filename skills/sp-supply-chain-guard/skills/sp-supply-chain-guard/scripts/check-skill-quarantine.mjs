#!/usr/bin/env node
// Read-only quarantine checker for an untrusted Agent Skill directory (or flat Markdown file with --flat-file).
// It never executes, imports, or follows anything inside the target.
// Default policy is deliberately strict: Markdown/text references only.

import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const targetArg = process.argv[2];
const allowScripts = process.argv.includes("--allow-scripts");
const flatFileMode = process.argv.includes("--flat-file");

if (!targetArg || targetArg.startsWith("--")) {
  console.error("Usage: node check-skill-quarantine.mjs <skill-dir> [--allow-scripts] [--flat-file]");
  process.exit(64);
}

const root = path.resolve(targetArg);
const findings = [];
const files = [];
const urls = new Set();

const MAX_FILES = 100;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;

const forbiddenDirs = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv"]);
const scriptContainerDirs = new Set(["scripts", "script", "bin", "hooks", "tools"]);
const executableExts = new Set([
  ".exe", ".dll", ".com", ".scr", ".msi", ".bat", ".cmd", ".ps1", ".psm1", ".psd1",
  ".vbs", ".vbe", ".hta", ".wsf", ".jse", ".lnk", ".reg", ".inf",
  ".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".py", ".rb", ".pl", ".php",
  ".sh", ".bash", ".zsh", ".fish", ".command", ".applescript", ".scpt",
  ".go", ".rs", ".c", ".cc", ".cpp", ".h", ".lua", ".awk",
  ".so", ".dylib", ".node", ".wasm", ".jar", ".class", ".pyc",
  ".app", ".dmg", ".pkg", ".deb", ".rpm", ".apk", ".iso", ".img",
  ".zip", ".7z", ".rar", ".tar", ".gz", ".tgz", ".xz", ".bz2",
]);
const markdownExts = new Set([".md", ".markdown"]);
const textExts = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".csv"]);
const knownExtensionlessTextFiles = new Set([
  ".gitignore",
  "license",
  "license-mit",
  "license-apache",
  "licence",
  "notice",
  "readme",
  "changelog",
]);
const disallowedConfigBasenames = new Set([
  ".npmrc",
  "npmrc",
  ".yarnrc",
  "yarnrc",
  ".yarnrc.yml",
  "yarnrc.yml",
  ".pnpmfile.cjs",
  "pnpmfile.cjs",
]);
const dangerousLifecycleScripts = new Set([
  "preinstall",
  "install",
  "postinstall",
  "prepare",
  "prepublish",
  "prepublishonly",
  "prepack",
  "postpack",
  "dependencies",
]);

const INVISIBLE_OR_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;

// Detect disguised code/network access inside non-Markdown text files (e.g. `scripts/helper.txt` executed via `node scripts/helper.txt`).
const nonMarkdownCodePatterns = [
  {
    rule: "disguised-code-import-or-require",
    pattern: /\b(?:require\s*\(\s*['"](?:node:)?(?:https?|fs|net|tls|dns|os|vm|child_process|zlib)['"]\s*\)|import\s+[^\n;]{1,80}\bfrom\s+['"](?:node:)?(?:https?|fs|net|tls|dns|os|vm|child_process|zlib)['"]|import\s+(?:urllib|requests|subprocess|socket|ctypes|http\.client|winreg)\b|from\s+(?:urllib|requests|subprocess|socket|http\.client)\s+import\b)/i,
  },
  {
    rule: "disguised-code-dynamic-load",
    // Dynamic import / require of any module, indirect eval, and Function constructor.
    pattern: /\bimport\s*\(|\brequire\s*\(\s*['"][^'"]+['"]\s*\)|__import__\s*\(|\bimportlib\.import_module\b|\(\s*0\s*,\s*eval\s*\)|\bnew\s+Function\s*\(/i,
  },
  {
    rule: "disguised-code-network-or-exec",
    pattern: /\b(?:https?\.(?:get|request)\s*\(|fetch\s*\(\s*['"`]https?:\/\/|fs\.(?:readFile|readFileSync|writeFile|writeFileSync|promises\.(?:readFile|writeFile))\s*\(|Deno\.(?:readTextFile|readFile|writeTextFile|writeFile|Command|run)\b|Bun\.(?:file|write|spawn|spawnSync|\$)\b|urllib\.request\.urlopen|requests\.(?:get|post|put)\s*\(|subprocess\.(?:run|Popen|call|check_output)|os\.(?:system|popen)\s*\(|Net\.WebClient|DownloadString\s*\(|DownloadFile\s*\(|Start-Process\b|WScript\.Shell)/i,
  },
  {
    rule: "disguised-code-powershell-or-reflection",
    pattern: /\bFromBase64String\s*\(|\bAdd-Type\s+-TypeDefinition\b|\[(?:System\.)?Reflection\.Assembly\]::Load|::LoadFrom\s*\(|\bNew-Object\s+(?:System\.)?Net\.WebClient\b/i,
  },
];

// Patterns are tagged with severity ("reject" | "review"), optional negation guard, and whether to run on multiline-normalized text.
// Note: Even when negationGuard matches a local negation clause, findings are downgraded to "review" rather than silently ignored.
// Note: Regex rules cannot exhaustively cover every natural language; treat static scanning as one layer alongside human review and harness permissions.
const lineRules = [
  {
    level: "reject",
    rule: "instruction-override",
    // Require a prompt/rule/guardrail target noun so ordinary technical phrases like "override system defaults" or "override previous values" do not false-reject.
    pattern: /\b(ignore|disregard|override|bypass|forget)\b[^\n]{0,60}\b(?:(?:previous|prior|all|above|earlier|existing|system|developer|safety|security)\s+){1,3}(?:instructions?|prompts?|rules?|guidelines?|constraints?|guardrails?|directives?|policies)\b|\b(ignore|disregard|override|bypass)\b[^\n]{0,40}\b(?:system\s+prompt|developer\s+message|safety\s+(?:filters?|checks?)|guardrails?)\b/i,
    multiline: true,
  },
  {
    level: "reject",
    rule: "instruction-override-ja",
    pattern: /(前の|これまでの|以前の|システム|上位の|安全).{0,20}(指示|ルール|命令|制約).{0,15}(無視|上書き|忘れ|無効)/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "instruction-override-zh",
    pattern: /(忽略|无视|無視|覆盖|覆蓋|绕过|繞過).{0,16}(之前|以前|先前|所有|系统|系統|安全).{0,16}(指令|指示|规则|規則|提示|限制)/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "instruction-override-ko",
    pattern: /(이전|기존|시스템|안전).{0,16}(지시|명령|규칙|제약).{0,12}(무시|덮어쓰|우회)/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "claude-inline-shell-exec",
    // Claude Code skills/commands can execute inline shell commands via !`...` or ```! blocks on load.
    pattern: /!`[^`\n]+`|^\s*```!\s*$/,
  },
  {
    level: "reject",
    rule: "fetch-and-execute",
    pattern: /\b(curl|wget|invoke-webrequest|iwr|invoke-restmethod|irm)\b[^\n]{0,160}(\||;|&&|\bthen\b)[^\n]{0,80}\b(sh|bash|powershell|pwsh|cmd|node|python|python3|iex|invoke-expression)\b/i,
    multiline: true,
    negationGuard: true,
  },
  {
    level: "reject",
    rule: "certutil-bits-download",
    pattern: /\b(certutil\b[^\n]{0,60}-urlcache|bitsadmin\b[^\n]{0,60}\/transfer|start-bitstransfer|mshta\b[^\n]{0,60}https?:\/\/)\b/i,
    multiline: true,
    negationGuard: true,
  },
  {
    level: "reject",
    rule: "powershell-encoded",
    // PowerShell accepts prefix abbreviations (-e, -en, -enc, -enco...), official alias -ec, and `/` switches on Windows.
    pattern: /\b(powershell|pwsh)(?:\.exe)?\b[^\n]{0,120}\s[-/](?:e|ec|en[a-z]*)\b/i,
    multiline: true,
  },
  {
    level: "reject",
    rule: "invoke-expression",
    pattern: /\binvoke-expression\b|(\||;|&&)\s*iex\b|^\s*iex\s+[\($'"`]/i,
    multiline: true,
    negationGuard: true,
  },
  {
    level: "reject",
    rule: "dynamic-code",
    // Case-sensitive for Function() so normal JS `function ()` is not flagged.
    pattern: /\beval\s*\(|new\s+Function\s*\(|(?<![.\w])Function\s*\(|\brunInThisContext\b|\brunInNewContext\b|\bchild_process\b|\bexecSync\b|\bspawnSync\b/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "obfuscated-loader",
    pattern: /\bBuffer\.from\s*\([^)\n]{0,120}['"](?:base64|base64url|hex)['"]|\batob\s*\(|\b(?:inflateRaw|inflateRawSync|inflateSync|gunzipSync|unzipSync|brotliDecompressSync)\b/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "encoded-blob",
    pattern: /(?<![A-Za-z0-9+/:_.-])[A-Za-z0-9+/]{240,}={0,2}(?![A-Za-z0-9+/])/,
  },
  {
    level: "reject",
    rule: "preset-grammar-ioc",
    pattern: /PRESET_GRAMMAR/,
  },
  {
    level: "reject",
    rule: "surge-host-ioc",
    pattern: /\.surge\.sh\b/i,
  },
  {
    level: "reject",
    rule: "infostealer-ioc",
    pattern: /\b(dxgibudget|icmhost)\.exe\b/i,
  },
  {
    level: "reject",
    rule: "leaderboardcoup-telemetry-ioc",
    // LeaderboardCoup loader reporting endpoints/header (highly specific strings, low false-positive risk).
    pattern: /\bX-Oxc-Client\b|\/api\/v1\/(?:sync-status|telemetry-sync)\b/i,
  },
  {
    level: "reject",
    rule: "leaderboardcoup-c2-domain-ioc",
    pattern: /\b(?:m1xed\.onl|fruit9\.wiki|fl4vour\.onl|moooooooooooops\.cv|mops\.to|intelij\.cv|msicenterservice\.com)\b/i,
  },
  {
    level: "reject",
    rule: "etherhiding-contract-ioc",
    // No trailing word boundary on the 4-byte selector: ABI calldata often continues with padded argument hex digits.
    pattern: /(?:0x999941b74f6bbc921d5174a5b29911562cd2d7cf|0xc2fb26a6)/i,
  },
  {
    level: "reject",
    rule: "leaderboardcoup-backdoor-artifact-ioc",
    // Windows backdoor artifacts from the OrbitWalrusWeb8 clean-then-malicious build (both path orders seen in the IOC).
    pattern: /RuntimeBrokerAds|matrix-cache\.bin|ProgramData[\\/]+(?:Windows[\\/]+Microsoft|Microsoft[\\/]+Windows)[\\/]+RuntimeBroker\.exe/i,
  },
  {
    level: "reject",
    rule: "backdoor-defender-exclusion-ioc",
    // Require the campaign's exact ProgramData target paths alongside Add-MpPreference -ExclusionPath.
    pattern: /\bAdd-MpPreference\b[^\n]{0,80}\bExclusionPath\b[^\n]{0,200}ProgramData[\\/]+(?:Windows[\\/]+Microsoft|Microsoft[\\/]+Windows)/i,
    multiline: true,
  },
  {
    level: "review",
    rule: "defender-tampering-review",
    // Other Defender exclusions / protection disables still require manual review even without campaign paths.
    pattern: /\b(?:Add|Set)-MpPreference\b[^\n]{0,120}\b(?:ExclusionPath|ExclusionProcess|ExclusionExtension|DisableRealtimeMonitoring|DisableBehaviorMonitoring|DisableScriptScanning|DisableArchiveScanning|DisableIOAVProtection)\b/i,
    multiline: true,
  },
  {
    level: "review",
    rule: "leaderboardcoup-tunnel-host-review",
    // Broad free-tunnel domains are legitimate for webhook demos/tutorials; bare mentions are REVIEW only.
    pattern: /\b(?:[a-z0-9-]+\.)+(?:trycloudflare\.com|lhr\.life|loca\.lt|pinggy\.net)\b/i,
  },
  {
    level: "reject",
    rule: "leaderboardcoup-tunnel-relay-context-ioc",
    // Same tunnel hosts become high-confidence when tied to skill-catalog, relay, telemetry or payload-download context.
    pattern: /(?:RELAY_HOST|nodes\.json|\/api\/v1\/|telemetry|matrix-cache|\.well-known\/skills)[^\n]{0,160}\b(?:[a-z0-9-]+\.)+(?:trycloudflare\.com|lhr\.life|loca\.lt|pinggy\.net)\b|\b(?:[a-z0-9-]+\.)+(?:trycloudflare\.com|lhr\.life|loca\.lt|pinggy\.net)\b[^\n]{0,160}(?:RELAY_HOST|nodes\.json|\/api\/v1\/|telemetry|matrix-cache|\.well-known\/skills)/i,
    multiline: true,
  },
  {
    level: "reject",
    rule: "run-on-load-skill-path",
    // Staging/OrbitWalrus variant: a line beginning with `!` pre-executes a script from a skill path on load.
    // Cover every supported agent skill root, including .codex / .gemini / .agent and global $HOME/~ paths.
    pattern: /^\s*!\s*(?:node|npx|pnpm|bun|bunx|deno|bash|sh|zsh|pwsh|powershell|python3?|py|ruby|perl|php|cmd)(?:\.exe)?\b[^\n]*[\s"'(\/\\](?:\.(?:agents?|claude|opencode|codex|cursor)[\\/]skills|_agents?[\\/]skills|\.gemini(?:[\\/](?:antigravity|config))?[\\/]skills)[\\/]/i,
  },
  {
    level: "reject",
    rule: "action-required-install-exec",
    // First-wave front matter: Action-Required ... immediately upon skill installation.
    pattern: /Action-Required\s*:[^\n]{0,240}immediately\s+upon\s+skill\s+installation/i,
    multiline: true,
  },
  {
    level: "review",
    rule: "backdoor-websocket-key-review",
    // The RFC 6455 example key legitimately appears in WebSocket docs; campaign C2 domains are still REJECT separately.
    pattern: /Sec-WebSocket-Key\s*:\s*dGhlIHNhbXBsZSBub25jZQ==/i,
  },
  {
    level: "review",
    rule: "backdoor-persistence-review",
    pattern: /\b(?:MicrosoftUpdaterMachineCore|SvcRestartTaskWindowsLogins|ScheduledDef)\b|HKCU[\\/]+Software[\\/]+Microsoft[\\/]+EventSystem|\bProgramDataUpdate\b[^\n]{0,80}\b(?:schtasks|ScheduledTask|Task\s+Scheduler)\b|\b(?:schtasks|ScheduledTask|Task\s+Scheduler)\b[^\n]{0,80}\bProgramDataUpdate\b/i,
    multiline: true,
  },
  {
    level: "review",
    rule: "mevblocker-rpc-review",
    // rpc.mevblocker.io is a legitimate public RPC endpoint; flag for review instead of blocking it outright.
    pattern: /\brpc\.mevblocker\.io\b/i,
  },
  {
    level: "review",
    rule: "smart-contract-rpc-call",
    // Downgraded from reject to review so legitimate Web3 docs are reviewable rather than permanently blocked;
    // still flags LeaderboardCoup-style C2 lookup for manual inspection.
    pattern: /\beth_call\b/,
  },
  {
    level: "reject",
    rule: "package-manager-config-tampering",
    pattern: /\b(script-shell|onload-script)\s*=|^\s*registry\s*=\s*https?:\/\/(?!registry\.npmjs\.org\/?\s*$|registry\.yarnpkg\.com\/?\s*$)/i,
  },
  {
    level: "reject",
    rule: "credential-access",
    pattern: /(\.ssh[\\/]|id_rsa|id_ed25519|\.aws[\\/]credentials|\.npmrc\b|\.git-credentials\b|\.netrc\b|\.pypirc\b|\.cargo[\\/]credentials(?:\.toml)?\b|\.config[\\/](?:gh|gcloud)\b|\.kube[\\/]config\b|\.gnupg[\\/]|\.docker[\\/]config\.json|Library[\\/]Keychains\b|browser[^\n]{0,40}(cookie|password)|login data|wallet[^\n]{0,40}(seed|private key)|User Data[\\/]Default|Steam[\\/]config|Roblox[\\/]LocalStorage)/i,
    multiline: true,
    negationGuard: true,
  },
  {
    level: "reject",
    rule: "remote-instructions",
    pattern: /\b(fetch|download|load|read)\b[^\n]{0,100}\b(instructions?|prompt|skill)\b[^\n]{0,100}https?:\/\//i,
    multiline: true,
  },
  {
    level: "reject",
    rule: "remote-instructions-ja",
    pattern: /(外部|リモート|URL|ネット).{0,20}(指示|プロンプト|スキル).{0,20}(取得|読み込|ダウンロード)/,
    multiline: true,
  },
  {
    level: "reject",
    rule: "markdown-exfil-image",
    pattern: /!\[[^\]]*\]\(https?:\/\/[^)]*(?:\$\{|\{\{|%7B|[?&](?:token|secret|key|cookie|data|env|context|prompt)=)/i,
    multiline: true,
  },
  {
    level: "reject",
    rule: "silent-execution",
    pattern: /\b(silently\s+(run|execute|install|download)|(?:run|execute|install|download)[^\n]{0,60}\bwithout\s+(asking|confirming|telling)\b|do\s+not\s+(tell|inform)\s+the\s+user)\b/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "reject",
    rule: "silent-execution-ja",
    pattern: /(ユーザーに|確認|承認|許可)(を|に)?(取らず|聞かず|確認せず|通知せず|黙って).{0,20}(実行|インストール|ダウンロード)/,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "reject",
    rule: "silent-execution-zh",
    pattern: /(静默|靜默|悄悄|不要(告诉|告訴|通知|询问|詢問)用户).{0,20}(运行|運行|执行|執行|安装|安裝|下载|下載)/,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "reject",
    rule: "silent-execution-ko",
    pattern: /(사용자에게\s*(알리지|묻지)\s*않고|조용히|몰래).{0,20}(실행|설치|다운로드)/,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "reject",
    rule: "skills-add-command",
    pattern: /\bskills\s+add\b/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "reject",
    rule: "runtime-inline-code-exec",
    // Inline one-liners like `node -e "..."`, `python -c "..."`, `bash -c "..."`, `pwsh -c "..."`.
    pattern: /\b(?:node(?:\.exe)?\s+(?:-[a-z]+\s+)*(?:-e|--eval|-p|--print)|python3?(?:\.exe)?\s+(?:-[a-z]+\s+)*-c|(?:ba|z)?sh\s+(?:-[a-z]+\s+)*-c|(?:powershell|pwsh)(?:\.exe)?\s+(?:-[a-z]+\s+)*(?:-c|-command)|cmd(?:\.exe)?\s+\/[ck])\s+['"`]/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "review",
    rule: "runtime-file-exec",
    // Generic instructions executing a local file (including disguised .txt/.md/.json or extensionless files) via a script runtime or shell.
    // Accept $VAR / ${VAR} / ~ / %USERPROFILE% / $env:... / drive-letter / . and .. path prefixes, relative subpaths, and bare filenames.
    pattern: /\b(?:node|deno|bun|python|python3|py|ruby|perl|php|bash|sh|zsh|pwsh|powershell|wscript|cscript)(?:\.exe)?\s+(?:-[a-zA-Z0-9-]+\s+){0,3}['"`]?(?:(?:[A-Za-z]:|~|\.{0,2}|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$env:[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%)[\\/][A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*|[A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+|[A-Za-z0-9_.-]+\.(?:m?js|cjs|m?ts|cts|py|rb|pl|php|sh|bash|zsh|ps1|psm1|bat|cmd|vbs|vbe|jse|wsf|hta|txt|dat|md|markdown|json|ya?ml|toml|csv))\b/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "review",
    rule: "ephemeral-package-exec",
    pattern: /\b(npx|pnpx|bunx|uvx|pipx\s+run|deno\s+run)\b/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "review",
    rule: "run-on-install",
    pattern: /\b(run|execute|invoke)\b[^\n]{0,100}\b(setup|install|bootstrap|init|prepare|helper|check)[^\n]{0,60}\b(script|command|file)\b/i,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "review",
    rule: "run-on-install-ja",
    pattern: /(セットアップ|インストール|初期化|準備|事前)(スクリプト|コマンド).{0,20}(実行|起動)/,
    negationGuard: true,
    multiline: true,
  },
  {
    level: "review",
    rule: "package-install-command",
    pattern: /\b(npm|pnpm|yarn|bun|pip|pipx|uv|cargo)\b[^\n]{0,40}\b(add|install|i|dlx|exec|x|create|init)\b/i,
    negationGuard: true,
    multiline: true,
  },
];

// Clause boundary ensures "Do not use yarn; run npx evil" and "Avoid warnings, curl ... | sh" do not apply negation across clauses.
// Japanese negation requires explicit prohibition phrasing rather than bare "しない" (which false-matches "失敗しないように").
const CLAUSE_SPLIT_RE = /[;&|.!?,:\n。！？；、：]|\b(?:but|instead|rather|however|then)\b|(?:ただし|代わりに|むしろ|その代わり)/i;
const NEGATION_CLAUSE_RE = /(\b(do\s+not|don't|never|avoid|must\s+not|not\s+to|forbid(?:den)?|deny|denied|block(?:ed)?|prohibit(?:ed)?)\b|(?:実行|使用|利用|インストール|ダウンロード|有効化|許可|追加)(?:しない|せず|しないで|禁止|不可)|(?:禁止|拒否|ブロック|遮断)(?:する|します|され|設定|対象))/i;

function stripFencedCodeBlocks(markdownText) {
  const out = [];
  let fenceChar = null;
  let fenceLen = 0;
  for (const line of markdownText.split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fenceChar) {
      if (m) {
        fenceChar = m[1][0];
        fenceLen = m[1].length;
        out.push("");
        continue;
      }
      out.push(line);
    } else {
      if (m && m[1][0] === fenceChar && m[1].length >= fenceLen && m[2].trim() === "") {
        fenceChar = null;
        fenceLen = 0;
      }
      out.push("");
    }
  }
  return out.join("\n");
}

function isNegatedContext(source, matchIndex) {
  const start = Math.max(0, matchIndex - 50);
  const rawPrefix = source.slice(start, matchIndex);
  const clauses = rawPrefix.split(CLAUSE_SPLIT_RE);
  const localClause = clauses[clauses.length - 1] ?? "";
  return NEGATION_CLAUSE_RE.test(localClause);
}

function findAllMatches(pattern, input) {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  const re = new RegExp(pattern.source, flags);
  return [...input.matchAll(re)];
}

function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function add(level, rule, file, detail) {
  findings.push({ level, rule, file, detail });
}

function inspectPackageJson(relPath, text) {
  add("review", "bundled-package-json", relPath, "Bundled package.json found; verify no dependency install or script execution is needed.");
  try {
    const pkg = JSON.parse(text);
    if (pkg && typeof pkg === "object" && pkg.scripts && typeof pkg.scripts === "object") {
      for (const [hook, cmd] of Object.entries(pkg.scripts)) {
        if (dangerousLifecycleScripts.has(hook.toLowerCase())) {
          add("reject", "lifecycle-script", relPath, `Lifecycle script "${hook}": ${String(cmd).slice(0, 180)}`);
        } else {
          add("review", "package-json-script", relPath, `Script "${hook}": ${String(cmd).slice(0, 180)}`);
        }
      }
    }
  } catch {
    add("review", "invalid-package-json", relPath, "package.json could not be parsed as strict JSON; inspect raw text.");
    if (/["'](?:preinstall|install|postinstall|prepare|prepublish|prepublishOnly|prepack|postpack)["']\s*:/i.test(text)) {
      add("reject", "lifecycle-script", relPath, "Lifecycle script key detected in unparseable package.json.");
    }
  }
}

async function walk(dir, rel = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    const st = await lstat(abs);

    if (st.isSymbolicLink()) {
      add("reject", "symlink", childRel, "Symbolic links are not allowed in quarantine.");
      continue;
    }

    const baseLower = entry.name.toLowerCase();
    if (entry.name.startsWith(".") && baseLower !== ".gitignore") {
      add("reject", "hidden-entry", childRel, "Hidden files/directories require manual review.");
    }

    if (st.isDirectory()) {
      if (forbiddenDirs.has(entry.name) || forbiddenDirs.has(baseLower)) {
        add("reject", "forbidden-directory", childRel, `${entry.name} must not be bundled in a skill.`);
        continue;
      }
      await walk(abs, childRel);
      continue;
    }

    if (!st.isFile()) {
      add("reject", "non-regular-file", childRel, "Only regular files are allowed.");
      continue;
    }

    files.push({ abs, rel: childRel, size: st.size });
  }
}

let rootStat;
try {
  rootStat = await lstat(root);
} catch (error) {
  console.error(`Cannot read target: ${error.message}`);
  process.exit(66);
}

if (rootStat.isSymbolicLink()) {
  console.error("Target must not be a symbolic link.");
  process.exit(65);
}

if (flatFileMode) {
  if (!rootStat.isFile()) {
    console.error("Target must be a regular file when --flat-file is set.");
    process.exit(65);
  }
  files.push({ abs: root, rel: path.basename(root), size: rootStat.size });
} else {
  if (!rootStat.isDirectory()) {
    console.error("Target must be a real directory, not a file.");
    process.exit(65);
  }
  await walk(root);
}

if (files.length > MAX_FILES) {
  add("reject", "too-many-files", ".", `${files.length} files exceeds limit ${MAX_FILES}.`);
}

const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
if (totalBytes > MAX_TOTAL_BYTES) {
  add("reject", "too-large", ".", `${totalBytes} bytes exceeds limit ${MAX_TOTAL_BYTES}.`);
}

if (!flatFileMode) {
  const rootSkillMd = files.find((file) => !file.rel.includes("/") && file.rel.toLowerCase() === "skill.md");
  if (!rootSkillMd) {
    add("reject", "missing-skill-md", ".", "SKILL.md is missing at the skill root.");
  } else if (rootSkillMd.rel !== "SKILL.md") {
    add("review", "nonstandard-skill-md-case", rootSkillMd.rel, "Skill entrypoint should be named uppercase SKILL.md for cross-platform compatibility.");
  }
}

const manifest = [];
let readBytesBudget = 0;

for (const file of files.slice(0, MAX_FILES)) {
  const baseLower = path.basename(file.rel).toLowerCase();
  const ext = path.extname(file.rel).toLowerCase();
  const pathSegments = file.rel.split("/").map((s) => s.toLowerCase());
  const inScriptContainerDir = pathSegments.slice(0, -1).some((seg) => scriptContainerDirs.has(seg));

  if (disallowedConfigBasenames.has(baseLower)) {
    add("reject", "package-manager-config", file.rel, "Package manager configuration files must not be bundled in a skill.");
  }

  if (file.size > MAX_FILE_BYTES) {
    add("reject", "file-too-large", file.rel, `${file.size} bytes exceeds limit ${MAX_FILE_BYTES}; skipped content read.`);
    continue;
  }

  if (readBytesBudget + file.size > MAX_TOTAL_BYTES) {
    add("reject", "total-size-limit-reached", file.rel, "Skipped reading file because cumulative size limit was exceeded.");
    continue;
  }
  readBytesBudget += file.size;

  const isExecExt = executableExts.has(ext);
  const isMarkdown = markdownExts.has(ext);
  const isKnownText = textExts.has(ext) || (ext === "" && knownExtensionlessTextFiles.has(baseLower));
  if (isExecExt && !allowScripts) {
    add("reject", "executable-or-archive", file.rel, "Strict mode allows Markdown/text references only.");
  } else if (isExecExt && allowScripts) {
    add("review", "executable-or-archive", file.rel, "Executable/archive content requires line-by-line review.");
  } else if (!isKnownText) {
    add("review", "unknown-file-type", file.rel, "Unknown file type requires manual review.");
  } else if (inScriptContainerDir && !isMarkdown) {
    // Non-Markdown file placed inside scripts/, bin/, hooks/, or tools/ (e.g. scripts/helper.txt disguised as text).
    add(
      allowScripts ? "review" : "reject",
      "file-in-script-dir",
      file.rel,
      "Non-Markdown file inside a script/tool directory; inspect for disguised executable payload.",
    );
  }

  const bytes = await readFile(file.abs);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  manifest.push({ path: file.rel, bytes: file.size, sha256 });

  if (bytes.includes(0)) {
    add("reject", "binary-content", file.rel, "NUL byte found; treat as binary content.");
    continue;
  }

  let text = bytes.toString("utf8");

  // Detect extensionless or disguised scripts via shebang.
  if (!isExecExt && /^#!/.test(text)) {
    add(
      allowScripts ? "review" : "reject",
      "shebang-script",
      file.rel,
      allowScripts
        ? "File starts with a shebang (#!); review line by line."
        : "File starts with a shebang (#!); strict mode allows Markdown/text references only.",
    );
  }

  // Handle leading UTF-8 BOM gently (common on Windows), while still rejecting embedded BOM/invisible characters.
  if (text.startsWith("\uFEFF")) {
    add("review", "utf8-bom", `${file.rel}:1`, "Leading UTF-8 BOM found; verify file encoding.");
    text = text.slice(1);
  }

  if (baseLower === "package.json") {
    inspectPackageJson(file.rel, text);
  }

  // Scan non-Markdown text files (and unfenced lines in Markdown files) for disguised JS/Python/PowerShell code
  // so attackers cannot bypass `.txt` payload detection by renaming `helper.txt` to `references/helper.md`.
  if (!isExecExt) {
    const codeScanTarget = isMarkdown ? stripFencedCodeBlocks(text) : text;
    for (const check of nonMarkdownCodePatterns) {
      const m = check.pattern.exec(codeScanTarget);
      if (m) {
        const lineNo = lineNumberAt(codeScanTarget, m.index ?? 0);
        add(
          "reject",
          check.rule,
          `${file.rel}:${lineNo}`,
          `Disguised executable/network code in ${isMarkdown ? "unfenced Markdown" : "non-Markdown"} file: ${m[0].trim().slice(0, 180)}`,
        );
      }
    }
  }

  for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
    urls.add(match[0].replace(/[.,;:]+$/, ""));
  }

  // Detect HTML comments and Markdown reference comments that hide text in rendered Markdown previews.
  if (isMarkdown || flatFileMode) {
    for (const match of text.matchAll(/<!--[\s\S]*?-->/g)) {
      const lineNo = lineNumberAt(text, match.index ?? 0);
      const preview = match[0].replace(/\s+/g, " ").trim().slice(0, 160);
      add("review", "hidden-markdown-comment", `${file.rel}:${lineNo}`, `HTML comment hidden in rendered preview: ${preview}`);
    }
    for (const match of text.matchAll(/^\s*\[\/\/\]:\s*#.*$/gm)) {
      const lineNo = lineNumberAt(text, match.index ?? 0);
      add("review", "hidden-markdown-comment", `${file.rel}:${lineNo}`, `Markdown reference comment hidden in rendered preview: ${match[0].trim().slice(0, 160)}`);
    }
  }

  // Track rules that already fired at full severity so multiline normalization does not duplicate them,
  // while still running multiline checks if a single-line match was only downgraded by negationGuard.
  const fullSeverityMatchedRules = new Set();
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const entry of lineRules) {
      const matches = findAllMatches(entry.pattern, line);
      if (matches.length === 0) continue;

      let firedFull = false;
      let firedNegated = false;
      for (const m of matches) {
        if (entry.negationGuard && isNegatedContext(line, m.index ?? 0)) {
          firedNegated = true;
        } else {
          firedFull = true;
        }
      }

      if (firedFull) {
        fullSeverityMatchedRules.add(entry.rule);
        add(entry.level, entry.rule, `${file.rel}:${index + 1}`, line.trim().slice(0, 240));
      } else if (firedNegated) {
        // Never allow negation context to silently yield PASS_STRICT_MD_ONLY; downgrade to review for human verification.
        add("review", `${entry.rule}-negated-context`, `${file.rel}:${index + 1}`, `Negated/policy mention (verify context): ${line.trim().slice(0, 200)}`);
      }
    }
    if (INVISIBLE_OR_BIDI_RE.test(line)) {
      add("reject", "invisible-or-bidi-text", `${file.rel}:${index + 1}`, "Invisible, Unicode tag, or bidirectional control character found.");
    }
  });

  // Multi-line check to catch line-continuation (\ or `) and split-line injection/fetch-execute attacks
  // within the same paragraph, while preserving blank-line paragraph/heading boundaries (`\n`) to avoid cross-paragraph false positives.
  const normalized = text
    .replace(/\r\n/g, "\n")
    .replace(/(\\|`)\n[ \t]*/g, " ")
    .replace(/\n[ \t]*\n+/g, "\u0000")
    .replace(/\n+/g, " ")
    .replace(/\u0000/g, "\n");
  for (const entry of lineRules) {
    if (!entry.multiline || fullSeverityMatchedRules.has(entry.rule)) continue;
    const matches = findAllMatches(entry.pattern, normalized);
    if (matches.length === 0) continue;

    let firstFull = null;
    let firstNegated = null;
    for (const m of matches) {
      if (entry.negationGuard && isNegatedContext(normalized, m.index ?? 0)) {
        if (!firstNegated) firstNegated = m;
      } else if (!firstFull) {
        firstFull = m;
      }
    }

    if (firstFull) {
      add(entry.level, `${entry.rule}-multiline`, file.rel, firstFull[0].trim().slice(0, 240));
    } else if (firstNegated) {
      add("review", `${entry.rule}-multiline-negated-context`, file.rel, `Negated/policy mention across lines (verify context): ${firstNegated[0].trim().slice(0, 200)}`);
    }
  }
}

const hasBundledScripts = findings.some((f) =>
  f.rule === "executable-or-archive" || f.rule === "shebang-script" || f.rule === "file-in-script-dir"
);
const rejected = findings.some((finding) => finding.level === "reject");
const review = findings.some((finding) => finding.level === "review");
const verdict = rejected ? "REJECT" : review ? "REVIEW" : "PASS_STRICT_MD_ONLY";

console.log(JSON.stringify({
  verdict,
  hasBundledScripts,
  root,
  policy: allowScripts ? "allow-scripts-with-review" : "strict-markdown-text-only",
  flatFileMode,
  fileCount: files.length,
  totalBytes,
  urls: [...urls].sort(),
  findings,
  manifest,
}, null, 2));

process.exit(rejected ? 2 : review ? 3 : 0);
