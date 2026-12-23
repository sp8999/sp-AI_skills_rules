[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string[]]$Agents,

  [ValidateSet("pnpm", "npm")]
  [string]$PackageManager = "pnpm",

  [switch]$Force,

  [switch]$DryRun,

  [switch]$SkipVerify
)

$ErrorActionPreference = "Stop"
$isDryRun = [bool]$WhatIfPreference -or [bool]$DryRun
# In Windows PowerShell 5.1, `powershell -File install.ps1 ... -WhatIf` sets $WhatIfPreference before the script runs,
# which suppresses internal read-only cmdlets such as Get-FileHash. Capture the intent above, then clear the preference;
# this script manages dry-run behavior explicitly and exits before any write when $isDryRun is true.
if ($WhatIfPreference) { $WhatIfPreference = $false }

$validAgents = @("antigravity", "opencode1", "opencode2", "codex", "claude")
$selectedAgents = @()
foreach ($item in $Agents) {
  foreach ($part in ($item -split ",")) {
    $trimmed = $part.Trim().ToLowerInvariant()
    if (-not $trimmed) { continue }
    if ($validAgents -notcontains $trimmed) {
      throw "Unknown agent: '$trimmed'. Valid agents: $($validAgents -join ', ')"
    }
    if ($selectedAgents -notcontains $trimmed) {
      $selectedAgents += $trimmed
    }
  }
}

if ($selectedAgents.Count -eq 0) {
  throw "-Agents must specify at least one agent: $($validAgents -join ', ')"
}

$source = $PSScriptRoot
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# 1. Verify package integrity against bundled SHA256SUMS before touching anything on disk.
$sumsFile = Join-Path $source "SHA256SUMS"
if (-not $SkipVerify) {
  if (-not (Test-Path $sumsFile)) {
    throw "SHA256SUMS not found in $source. Verify distribution integrity or re-run with -SkipVerify if intentionally running an unsigned local edit."
  }
  $checkedCount = 0
  $listedFiles = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($line in [System.IO.File]::ReadAllLines($sumsFile, $utf8NoBom)) {
    $trimmedLine = $line.Trim()
    if (-not $trimmedLine -or $trimmedLine.StartsWith("#")) { continue }
    if ($trimmedLine -notmatch '^([0-9a-fA-F]{64})\s+\*?(.+)$') {
      throw "Malformed entry in SHA256SUMS: $trimmedLine"
    }
    $expectedHash = $Matches[1].ToLowerInvariant()
    $relPath = $Matches[2].Trim()
    [void]$listedFiles.Add(($relPath -replace "\\", "/"))
    $fullPath = Join-Path $source ($relPath -replace "/", "\")
    if (-not (Test-Path -LiteralPath $fullPath -PathType Leaf)) {
      throw "Integrity check failed: missing file '$relPath' listed in SHA256SUMS."
    }
    $actualHash = (Get-FileHash -LiteralPath $fullPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualHash -ne $expectedHash) {
      throw "Integrity check failed for '$relPath': expected $expectedHash, got $actualHash."
    }
    $checkedCount++
  }
  if ($listedFiles.Count -eq 0) {
    throw "Integrity check failed: SHA256SUMS contains no file entries."
  }
  # Completeness: every package file must be covered by SHA256SUMS. This prevents unlisted files from being copied
  # (for example an extra file inside skills/sp-supply-chain-guard) or a manifest line being silently removed.
  $sourceFull = [System.IO.Path]::GetFullPath($source).TrimEnd('\') + '\'
  $unlistedFiles = [System.Collections.Generic.List[string]]::new()
  foreach ($file in Get-ChildItem -LiteralPath $source -Recurse -File -Force) {
    $rel = ($file.FullName.Substring($sourceFull.Length) -replace "\\", "/")
    $segments = $rel -split "/"
    if (($segments -contains ".git") -or ($segments -contains "node_modules")) { continue }
    if ($rel -ieq "SHA256SUMS") { continue }
    if (-not $listedFiles.Contains($rel)) { $unlistedFiles.Add($rel) }
  }
  if ($unlistedFiles.Count -gt 0) {
    throw ("Integrity check failed: unlisted file(s) found in package: " + ($unlistedFiles -join ", ") + ". Do not install a modified or incomplete package.")
  }
  Write-Host "Verified $checkedCount files against SHA256SUMS (complete file set)."
}

$coreSource = Join-Path $source "skills\sp-supply-chain-guard"
$coreDest = Join-Path $HOME ".agents\skills\sp-supply-chain-guard"
$adapterDest = Join-Path $HOME ".agents\adapters"
$manifestPath = Join-Path $adapterDest ".sp-supply-chain-guard-manifest.txt"
$claudeConfigDir = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME ".claude" }
$claudeSkills = Join-Path $claudeConfigDir "skills"
$claudeSkillDest = Join-Path $claudeSkills "sp-supply-chain-guard"

if ($PackageManager -eq "npm") {
  $commonFiles = @("npm-mode/global-rules.md", "npm-mode/README.md")
  $adapterFiles = @{
    antigravity = @("npm-mode/antigravity-permissions.txt", "npm-mode/antigravity-cli-settings.json", "antigravity-INSTALL.md")
    opencode1   = @("npm-mode/opencode-v1-existing-skills-ask.jsonc", "npm-mode/opencode-v1.jsonc", "opencode-INSTALL.md")
    opencode2   = @("npm-mode/opencode-v2-existing-skills-ask.jsonc", "npm-mode/opencode-v2.jsonc", "opencode-INSTALL.md")
    codex       = @("codex-config.toml", "codex-permission-profile.toml", "npm-mode/codex-execpolicy.rules", "codex-INSTALL.md")
    claude      = @("npm-mode/claude-settings.json", "claude-INSTALL.md")
  }
} else {
  $commonFiles = @("global-rules.md")
  $adapterFiles = @{
    antigravity = @("antigravity-permissions.txt", "antigravity-cli-settings.json", "antigravity-INSTALL.md")
    opencode1   = @("opencode-v1-existing-skills-ask.jsonc", "opencode-v1.jsonc", "opencode-INSTALL.md")
    opencode2   = @("opencode-v2-existing-skills-ask.jsonc", "opencode-v2.jsonc", "opencode-INSTALL.md")
    codex       = @("codex-config.toml", "codex-permission-profile.toml", "codex-execpolicy.rules", "codex-INSTALL.md")
    claude      = @("claude-settings.json", "claude-INSTALL.md")
  }
}

$filesToCopy = @($commonFiles)
foreach ($agent in $selectedAgents) {
  foreach ($file in $adapterFiles[$agent]) {
    if ($filesToCopy -notcontains $file) {
      $filesToCopy += $file
    }
  }
}

$plannedManagedFiles = @($filesToCopy)
if ($selectedAgents -contains "antigravity") {
  $plannedManagedFiles += "antigravity-permissions.resolved.txt"
  $plannedManagedFiles += "antigravity-cli-settings.resolved.json"
}

# Read previously installed managed adapter file list (never delete user-owned files in ~/.agents/adapters).
$previousManagedFiles = @()
if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
  foreach ($line in [System.IO.File]::ReadAllLines($manifestPath, $utf8NoBom)) {
    $rel = $line.Trim()
    if ($rel -and -not $rel.StartsWith("#")) {
      $previousManagedFiles += $rel
    }
  }
}
$obsoleteManagedFiles = @($previousManagedFiles | Where-Object { $plannedManagedFiles -notcontains $_ })

# 2. Check existing destinations before changing anything: never overwrite or delete without -Force.
$existingTargets = @()
if (Test-Path -LiteralPath $coreDest) {
  $existingTargets += $coreDest
}
if (($selectedAgents -contains "claude") -and (Test-Path -LiteralPath $claudeSkillDest)) {
  $existingTargets += $claudeSkillDest
}
foreach ($rel in $plannedManagedFiles) {
  $dest = Join-Path $adapterDest ($rel -replace "/", "\")
  if (Test-Path -LiteralPath $dest) {
    $existingTargets += $dest
  }
}
foreach ($rel in $obsoleteManagedFiles) {
  $dest = Join-Path $adapterDest ($rel -replace "/", "\")
  if (Test-Path -LiteralPath $dest) {
    $existingTargets += "$dest (stale managed adapter)"
  }
}

if ($isDryRun) {
  Write-Host "[DRY-RUN] No files will be modified."
  Write-Host "[DRY-RUN] Selected agents: $($selectedAgents -join ', ')"
  Write-Host "[DRY-RUN] Package manager mode: $PackageManager"
  if (Test-Path -LiteralPath $coreDest) {
    Write-Host "[DRY-RUN] Would back up and replace core skill: $coreDest"
  } else {
    Write-Host "[DRY-RUN] Would install core skill: $coreDest"
  }
  foreach ($rel in $plannedManagedFiles) {
    Write-Host "[DRY-RUN] Would write managed adapter: $(Join-Path $adapterDest ($rel -replace '/', '\'))"
  }
  foreach ($rel in $obsoleteManagedFiles) {
    Write-Host "[DRY-RUN] Would remove obsolete managed adapter (listed in manifest): $(Join-Path $adapterDest ($rel -replace '/', '\'))"
  }
  if ($selectedAgents -contains "claude") {
    Write-Host "[DRY-RUN] Would install/update Claude skill copy: $claudeSkillDest"
  } elseif (Test-Path -LiteralPath $claudeSkillDest) {
    Write-Host "[DRY-RUN] WARNING: Existing Claude skill copy found at $claudeSkillDest while 'claude' is not selected."
  }
  Write-Host "[DRY-RUN] User-owned files in $adapterDest will NOT be deleted."
  exit 0
}

if (($existingTargets.Count -gt 0) -and (-not $Force)) {
  [Console]::Error.WriteLine(
    "Existing files detected. Refusing to overwrite or remove without -Force:`n  - " +
    ($existingTargets -join "`n  - ") +
    "`nRun with -WhatIf / -DryRun to preview changes, or re-run with -Force to back up existing skills and update managed files safely."
  )
  exit 2
}

$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backupRoot = Join-Path $HOME ".agents\backups\sp-supply-chain-guard-$timestamp"
$backedUp = $false

function Backup-And-ReplaceDir([string]$SourceDir, [string]$DestDir, [string]$BackupLabel) {
  New-Item -ItemType Directory -Force (Split-Path $DestDir) | Out-Null
  if (Test-Path -LiteralPath $DestDir) {
    $backupTarget = Join-Path $backupRoot $BackupLabel
    New-Item -ItemType Directory -Force (Split-Path $backupTarget) | Out-Null
    Move-Item -LiteralPath $DestDir -Destination $backupTarget
    $script:backedUp = $true
  }
  Copy-Item -Recurse -Force $SourceDir $DestDir
}

# 3. Install core skill (with backup if replacing).
Backup-And-ReplaceDir -SourceDir $coreSource -DestDir $coreDest -BackupLabel "agents-skill"

# 4. Copy selected adapters into ~/.agents/adapters without wiping user-owned files.
New-Item -ItemType Directory -Force $adapterDest | Out-Null

foreach ($rel in $filesToCopy) {
  $src = Join-Path $source ("adapters\" + ($rel -replace "/", "\"))
  $dest = Join-Path $adapterDest ($rel -replace "/", "\")
  New-Item -ItemType Directory -Force (Split-Path $dest) | Out-Null
  Copy-Item -Force -LiteralPath $src -Destination $dest
}

# Pre-resolve <user> / __HOME__ + Windows browser profile paths for Antigravity.
if ($selectedAgents -contains "antigravity") {
  $homeSlash = ($HOME -replace "\\", "/").TrimEnd("/")
  $permTemplateRel = if ($PackageManager -eq "npm") { "npm-mode\antigravity-permissions.txt" } else { "antigravity-permissions.txt" }
  $cliTemplateRel = if ($PackageManager -eq "npm") { "npm-mode\antigravity-cli-settings.json" } else { "antigravity-cli-settings.json" }

  $winSensitivePaths = @(
    "$homeSlash/.ssh",
    "$homeSlash/.aws",
    "$homeSlash/.npmrc",
    "$homeSlash/.git-credentials",
    "$homeSlash/.netrc",
    "$homeSlash/.pypirc",
    "$homeSlash/.cargo/credentials.toml",
    "$homeSlash/.config/gh",
    "$homeSlash/.kube",
    "$homeSlash/.docker",
    "$homeSlash/.gnupg",
    "$homeSlash/.config/gcloud",
    "$homeSlash/AppData/Local/Google/Chrome/User Data",
    "$homeSlash/AppData/Local/Microsoft/Edge/User Data",
    "$homeSlash/AppData/Roaming/Mozilla/Firefox/Profiles"
  )

  $resolvedLines = @()
  foreach ($p in $winSensitivePaths) { $resolvedLines += "read_file($p)" }
  foreach ($p in $winSensitivePaths) { $resolvedLines += "write_file($p)" }
  $resolvedPathsBlock = $resolvedLines -join "`n"

  $rawPerm = [System.IO.File]::ReadAllText((Join-Path $source "adapters\$permTemplateRel"), $utf8NoBom)
  $resolvedPerm = [regex]::Replace(
    $rawPerm,
    "(?ms)^# Choose the OS-matching path lines below.*?^# END_OS_PATHS\r?",
    $resolvedPathsBlock
  )
  [System.IO.File]::WriteAllText((Join-Path $adapterDest "antigravity-permissions.resolved.txt"), $resolvedPerm, $utf8NoBom)

  $rawCli = [System.IO.File]::ReadAllText((Join-Path $source "adapters\$cliTemplateRel"), $utf8NoBom)
  $escapedHomeForJson = $homeSlash.Replace('\', '\\').Replace('"', '\"')
  $cliObj = ($rawCli.Replace("__HOME__", $escapedHomeForJson)) | ConvertFrom-Json
  $browserPaths = @(
    "$homeSlash/AppData/Local/Google/Chrome/User Data",
    "$homeSlash/AppData/Local/Microsoft/Edge/User Data",
    "$homeSlash/AppData/Roaming/Mozilla/Firefox/Profiles"
  )
  $denyList = [System.Collections.Generic.List[string]]::new()
  foreach ($entry in $cliObj.permissions.deny) { $denyList.Add([string]$entry) }
  foreach ($bp in $browserPaths) {
    $denyList.Add("read_file($bp)")
    $denyList.Add("write_file($bp)")
  }
  $cliObj.permissions.deny = $denyList.ToArray()
  $resolvedCliJson = $cliObj | ConvertTo-Json -Depth 10
  [System.IO.File]::WriteAllText((Join-Path $adapterDest "antigravity-cli-settings.resolved.json"), "$resolvedCliJson`n", $utf8NoBom)
}

# Remove ONLY obsolete files previously installed by this package (listed in manifest), never user files.
$adapterDestFull = [System.IO.Path]::GetFullPath($adapterDest).TrimEnd('\') + '\'
foreach ($oldRel in $obsoleteManagedFiles) {
  if ($oldRel -match '(^|[\\/])\.\.([\\/]|$)' -or [System.IO.Path]::IsPathRooted($oldRel)) {
    continue
  }
  $candidate = [System.IO.Path]::GetFullPath((Join-Path $adapterDest ($oldRel -replace "/", "\")))
  if (-not $candidate.StartsWith($adapterDestFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    continue
  }
  if (Test-Path -LiteralPath $candidate -PathType Leaf) {
    Remove-Item -LiteralPath $candidate -Force
  }
}
# Remove npm-mode subdirectory only if it is completely empty.
$npmModeDir = Join-Path $adapterDest "npm-mode"
if ((Test-Path -LiteralPath $npmModeDir -PathType Container) -and ((Get-ChildItem -Force -LiteralPath $npmModeDir).Count -eq 0)) {
  Remove-Item -LiteralPath $npmModeDir
}

# Write updated manifest of package-managed files.
$manifestHeader = "# Managed by sp-supply-chain-guard install.ps1. Only files listed here are updated/removed on reinstall."
$manifestContent = (@($manifestHeader) + ($plannedManagedFiles | Sort-Object -Unique)) -join "`n"
[System.IO.File]::WriteAllText($manifestPath, "$manifestContent`n", $utf8NoBom)

# 5. Claude skill installation or stale-copy warning.
if ($selectedAgents -contains "claude") {
  Backup-And-ReplaceDir -SourceDir $coreSource -DestDir $claudeSkillDest -BackupLabel "claude-skill"
} elseif (Test-Path -LiteralPath $claudeSkillDest) {
  Write-Warning (
    "Stale Claude skill copy detected at '$claudeSkillDest' while 'claude' is not selected. " +
    "OpenCode also reads .claude/skills, so an outdated copy will trigger a SHA-256 mismatch (REJECT) during audit. " +
    "Either re-run with '-Agents $($selectedAgents -join ','),claude -Force' to keep it updated, or remove it manually if unused."
  )
}

$globalRulesRel = if ($PackageManager -eq "npm") { "npm-mode\global-rules.md" } else { "global-rules.md" }

Write-Host "Installed core skill: $coreDest"
if ($backedUp) {
  Write-Host "Previous skill backup saved to: $backupRoot"
}
Write-Host "Selected agents only: $($selectedAgents -join ', ')"
Write-Host "Package manager mode: $PackageManager"
Write-Host "Adapter snippets copied to: $adapterDest (user-owned files preserved)"
Write-Host "Always-on global rules snippet: $(Join-Path $adapterDest $globalRulesRel)"
Write-Host "Next: audit existing skills before allowlisting anything:"
Write-Host "node `"$coreDest\scripts\audit-existing-skills.mjs`" --agents $($selectedAgents -join ',') --out `"$HOME\.agents\audit`""
