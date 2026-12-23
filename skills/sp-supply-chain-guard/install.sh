#!/bin/sh
# sp-supply-chain-guard installer for Linux and macOS.
# Usage:
#   sh ./install.sh --agents antigravity,opencode2 [--package-manager pnpm|npm] [--dry-run] [--force] [--skip-verify]
set -eu

agents=""
package_manager="pnpm"
dry_run=0
force=0
skip_verify=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --agents)
      if [ "$#" -lt 2 ]; then
        echo "--agents requires a value." >&2
        exit 64
      fi
      agents="$2"
      shift 2
      ;;
    --package-manager)
      if [ "$#" -lt 2 ]; then
        echo "--package-manager requires a value (pnpm or npm)." >&2
        exit 64
      fi
      package_manager="$2"
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift 1
      ;;
    --force)
      force=1
      shift 1
      ;;
    --skip-verify)
      skip_verify=1
      shift 1
      ;;
    -h|--help)
      echo "Usage: sh ./install.sh --agents antigravity,opencode1,opencode2,codex,claude [--package-manager pnpm|npm] [--dry-run] [--force] [--skip-verify]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 64
      ;;
  esac
done

if [ -z "$agents" ]; then
  echo "--agents is required. Example: sh ./install.sh --agents antigravity,opencode2" >&2
  exit 64
fi

case "$package_manager" in
  pnpm|npm) ;;
  *)
    echo "--package-manager must be pnpm or npm" >&2
    exit 64
    ;;
esac

os_name="$(uname -s)"
case "$os_name" in
  Linux) platform="linux" ;;
  Darwin) platform="macos" ;;
  *)
    echo "Unsupported OS for install.sh: $os_name. Use install.ps1 on Windows." >&2
    exit 65
    ;;
esac

source_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

# 1. Verify package integrity against bundled SHA256SUMS before touching anything on disk.
verify_checksums() {
  sums_file="$source_dir/SHA256SUMS"
  if [ ! -f "$sums_file" ]; then
    echo "SHA256SUMS not found in $source_dir. Verify distribution integrity or pass --skip-verify for unsigned local edits." >&2
    exit 66
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    hash_cmd="sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    hash_cmd="shasum -a 256"
  else
    echo "Neither sha256sum nor shasum found; install coreutils/shasum or pass --skip-verify after manual review." >&2
    exit 66
  fi

  checked=0
  listed_files=""
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line="$(printf '%s' "$raw_line" | tr -d '\r')"
    case "$line" in
      ""|\#*) continue ;;
    esac
    expected="$(printf '%s' "$line" | awk '{print tolower($1)}')"
    rel="$(printf '%s' "$line" | sed 's/^[0-9a-fA-F]\{64\}[[:space:]]\{1,\}[*]\{0,1\}//')"
    listed_files="$(printf '%s\n%s' "$listed_files" "$rel")"
    target="$source_dir/$rel"
    if [ ! -f "$target" ]; then
      echo "Integrity check failed: missing file '$rel' listed in SHA256SUMS." >&2
      exit 66
    fi
    actual="$($hash_cmd "$target" | awk '{print tolower($1)}')"
    if [ "$actual" != "$expected" ]; then
      echo "Integrity check failed for '$rel': expected $expected, got $actual." >&2
      exit 66
    fi
    checked=$((checked + 1))
  done < "$sums_file"
  if [ "$checked" -eq 0 ]; then
    echo "Integrity check failed: SHA256SUMS contains no file entries." >&2
    exit 66
  fi
  # Completeness: every package file must be covered by SHA256SUMS. Unlisted files must never be copied silently.
  find "$source_dir" \( -name .git -o -name node_modules \) -prune -o -type f -print | {
    unlisted_found=0
    while IFS= read -r found_file; do
      rel="${found_file#"$source_dir"/}"
      [ "$rel" = "SHA256SUMS" ] && continue
      if ! printf '%s\n' "$listed_files" | grep -Fxq "$rel"; then
        echo "Integrity check failed: unlisted file found in package: '$rel'. Do not install a modified or incomplete package." >&2
        unlisted_found=1
      fi
    done
    [ "$unlisted_found" -eq 0 ]
  } || exit 66
  echo "Verified $checked files against SHA256SUMS (complete file set)."
}

if [ "$skip_verify" -eq 0 ]; then
  verify_checksums
fi

core_source="$source_dir/skills/sp-supply-chain-guard"
core_dest="$HOME/.agents/skills/sp-supply-chain-guard"
adapter_dest="$HOME/.agents/adapters"
manifest_path="$adapter_dest/.sp-supply-chain-guard-manifest.txt"
claude_config_dir="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
claude_skill_dest="$claude_config_dir/skills/sp-supply-chain-guard"

# Validate agent list before modifying anything on disk.
old_ifs="$IFS"
set -f
IFS=","
set -- $agents
IFS="$old_ifs"
set +f

normalized_agents=""
for raw_agent in "$@"; do
  agent="$(printf '%s' "$raw_agent" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  [ -z "$agent" ] && continue
  case "$agent" in
    antigravity|opencode1|opencode2|codex|claude)
      case ",$normalized_agents," in
        *",$agent,"*) ;;
        *)
          if [ -z "$normalized_agents" ]; then
            normalized_agents="$agent"
          else
            normalized_agents="$normalized_agents,$agent"
          fi
          ;;
      esac
      ;;
    *)
      echo "Unknown agent: $agent" >&2
      echo "Valid agents: antigravity, opencode1, opencode2, codex, claude" >&2
      exit 64
      ;;
  esac
done

if [ -z "$normalized_agents" ]; then
  echo "--agents must specify at least one valid agent." >&2
  exit 64
fi

has_agent() {
  case ",$normalized_agents," in
    *",$1,"*) return 0 ;;
    *) return 1 ;;
  esac
}

# Build deduplicated list of adapter files to copy (newline-separated).
planned_copy=""
add_copy() {
  case "
$planned_copy
" in
    *"
$1
"*) ;;
    *)
      if [ -z "$planned_copy" ]; then
        planned_copy="$1"
      else
        planned_copy="$planned_copy
$1"
      fi
      ;;
  esac
}

if [ "$package_manager" = "npm" ]; then
  add_copy "npm-mode/global-rules.md"
  add_copy "npm-mode/README.md"
  global_rules_rel="npm-mode/global-rules.md"
else
  add_copy "global-rules.md"
  global_rules_rel="global-rules.md"
fi

if has_agent "antigravity"; then
  if [ "$package_manager" = "npm" ]; then
    add_copy "npm-mode/antigravity-permissions.txt"
    add_copy "npm-mode/antigravity-cli-settings.json"
  else
    add_copy "antigravity-permissions.txt"
    add_copy "antigravity-cli-settings.json"
  fi
  add_copy "antigravity-INSTALL.md"
fi
if has_agent "opencode1"; then
  if [ "$package_manager" = "npm" ]; then
    add_copy "npm-mode/opencode-v1-existing-skills-ask.jsonc"
    add_copy "npm-mode/opencode-v1.jsonc"
  else
    add_copy "opencode-v1-existing-skills-ask.jsonc"
    add_copy "opencode-v1.jsonc"
  fi
  add_copy "opencode-INSTALL.md"
fi
if has_agent "opencode2"; then
  if [ "$package_manager" = "npm" ]; then
    add_copy "npm-mode/opencode-v2-existing-skills-ask.jsonc"
    add_copy "npm-mode/opencode-v2.jsonc"
  else
    add_copy "opencode-v2-existing-skills-ask.jsonc"
    add_copy "opencode-v2.jsonc"
  fi
  add_copy "opencode-INSTALL.md"
fi
if has_agent "codex"; then
  add_copy "codex-config.toml"
  add_copy "codex-permission-profile.toml"
  if [ "$package_manager" = "npm" ]; then
    add_copy "npm-mode/codex-execpolicy.rules"
  else
    add_copy "codex-execpolicy.rules"
  fi
  add_copy "codex-INSTALL.md"
fi
if has_agent "claude"; then
  if [ "$package_manager" = "npm" ]; then
    add_copy "npm-mode/claude-settings.json"
  else
    add_copy "claude-settings.json"
  fi
  add_copy "claude-INSTALL.md"
fi

planned_managed="$planned_copy"
if has_agent "antigravity"; then
  planned_managed="$planned_managed
antigravity-permissions.resolved.txt
antigravity-cli-settings.resolved.json"
fi

in_planned_managed() {
  case "
$planned_managed
" in
    *"
$1
"*) return 0 ;;
    *) return 1 ;;
  esac
}

# Collect obsolete previously-managed files from manifest (never touch user-owned files).
obsolete_managed=""
if [ -f "$manifest_path" ]; then
  while IFS= read -r raw_rel || [ -n "$raw_rel" ]; do
    rel="$(printf '%s' "$raw_rel" | tr -d '\r')"
    case "$rel" in
      ""|\#*) continue ;;
    esac
    if ! in_planned_managed "$rel"; then
      if [ -z "$obsolete_managed" ]; then
        obsolete_managed="$rel"
      else
        obsolete_managed="$obsolete_managed
$rel"
      fi
    fi
  done < "$manifest_path"
fi

# 2. Check existing destinations before changing anything: refuse overwrite/removal without --force.
existing_list=""
add_existing() {
  if [ -z "$existing_list" ]; then
    existing_list="  - $1"
  else
    existing_list="$existing_list
  - $1"
  fi
}

[ -e "$core_dest" ] && add_existing "$core_dest"
if has_agent "claude" && [ -e "$claude_skill_dest" ]; then
  add_existing "$claude_skill_dest"
fi

old_ifs="$IFS"
set -f
IFS="
"
for rel in $planned_managed; do
  [ -z "$rel" ] && continue
  [ -e "$adapter_dest/$rel" ] && add_existing "$adapter_dest/$rel"
done
for rel in $obsolete_managed; do
  [ -z "$rel" ] && continue
  [ -e "$adapter_dest/$rel" ] && add_existing "$adapter_dest/$rel (stale managed adapter)"
done
IFS="$old_ifs"
set +f

if [ "$dry_run" -eq 1 ]; then
  echo "[DRY-RUN] No files will be modified."
  echo "[DRY-RUN] Platform: $platform"
  echo "[DRY-RUN] Selected agents: $normalized_agents"
  echo "[DRY-RUN] Package manager mode: $package_manager"
  if [ -e "$core_dest" ]; then
    echo "[DRY-RUN] Would back up and replace core skill: $core_dest"
  else
    echo "[DRY-RUN] Would install core skill: $core_dest"
  fi
  old_ifs="$IFS"
  set -f
  IFS="
"
  for rel in $planned_managed; do
    [ -z "$rel" ] && continue
    echo "[DRY-RUN] Would write managed adapter: $adapter_dest/$rel"
  done
  for rel in $obsolete_managed; do
    [ -z "$rel" ] && continue
    echo "[DRY-RUN] Would remove obsolete managed adapter (listed in manifest): $adapter_dest/$rel"
  done
  IFS="$old_ifs"
  set +f
  if has_agent "claude"; then
    echo "[DRY-RUN] Would install/update Claude skill copy: $claude_skill_dest"
  elif [ -e "$claude_skill_dest" ]; then
    echo "[DRY-RUN] WARNING: Existing Claude skill copy found at $claude_skill_dest while 'claude' is not selected."
  fi
  echo "[DRY-RUN] User-owned files in $adapter_dest will NOT be deleted."
  exit 0
fi

if [ -n "$existing_list" ] && [ "$force" -eq 0 ]; then
  echo "Existing files detected. Refusing to overwrite or remove without --force:" >&2
  printf '%s\n' "$existing_list" >&2
  echo "Run with --dry-run to preview changes, or re-run with --force to back up existing skills and update managed files safely." >&2
  exit 2
fi

timestamp="$(date +%Y%m%d-%H%M%S)"
backup_root="$HOME/.agents/backups/sp-supply-chain-guard-$timestamp"
backed_up=0

backup_and_replace_dir() {
  src_dir="$1"
  dst_dir="$2"
  label="$3"
  mkdir -p "$(dirname "$dst_dir")"
  if [ -e "$dst_dir" ]; then
    mkdir -p "$backup_root"
    mv "$dst_dir" "$backup_root/$label"
    backed_up=1
  fi
  cp -R "$src_dir" "$dst_dir"
}

# 3. Install core skill (with backup if replacing).
backup_and_replace_dir "$core_source" "$core_dest" "agents-skill"

# 4. Copy selected adapters without wiping user-owned files in ~/.agents/adapters.
mkdir -p "$adapter_dest"

old_ifs="$IFS"
set -f
IFS="
"
for rel in $planned_copy; do
  [ -z "$rel" ] && continue
  dest="$adapter_dest/$rel"
  mkdir -p "$(dirname "$dest")"
  cp "$source_dir/adapters/$rel" "$dest"
done
IFS="$old_ifs"
set +f

resolve_antigravity_templates() {
  home_slash="${HOME%/}"
  if [ "$package_manager" = "npm" ]; then
    perm_src="$source_dir/adapters/npm-mode/antigravity-permissions.txt"
    cli_src="$source_dir/adapters/npm-mode/antigravity-cli-settings.json"
  else
    perm_src="$source_dir/adapters/antigravity-permissions.txt"
    cli_src="$source_dir/adapters/antigravity-cli-settings.json"
  fi

  SP_HOME_SLASH="$home_slash" SP_PLAT="$platform" awk '
    BEGIN { h = ENVIRON["SP_HOME_SLASH"]; plat = ENVIRON["SP_PLAT"] }
    { sub(/\r$/, "") }
    /^# Choose the OS-matching path lines below/ {
      print "read_file(" h "/.ssh)"
      print "read_file(" h "/.aws)"
      print "read_file(" h "/.npmrc)"
      print "read_file(" h "/.git-credentials)"
      print "read_file(" h "/.netrc)"
      print "read_file(" h "/.pypirc)"
      print "read_file(" h "/.cargo/credentials.toml)"
      print "read_file(" h "/.config/gh)"
      print "read_file(" h "/.kube)"
      print "read_file(" h "/.docker)"
      print "read_file(" h "/.gnupg)"
      print "read_file(" h "/.config/gcloud)"
      if (plat == "macos") {
        print "read_file(" h "/Library/Application Support/Google/Chrome)"
        print "read_file(" h "/Library/Application Support/Microsoft Edge)"
        print "read_file(" h "/Library/Application Support/Firefox/Profiles)"
        print "read_file(" h "/Library/Safari)"
        print "read_file(" h "/Library/Cookies)"
        print "read_file(" h "/Library/Keychains)"
      } else {
        print "read_file(" h "/.config/google-chrome)"
        print "read_file(" h "/.config/chromium)"
        print "read_file(" h "/.mozilla/firefox)"
      }
      print "write_file(" h "/.ssh)"
      print "write_file(" h "/.aws)"
      print "write_file(" h "/.npmrc)"
      print "write_file(" h "/.git-credentials)"
      print "write_file(" h "/.netrc)"
      print "write_file(" h "/.pypirc)"
      print "write_file(" h "/.cargo/credentials.toml)"
      print "write_file(" h "/.config/gh)"
      print "write_file(" h "/.kube)"
      print "write_file(" h "/.docker)"
      print "write_file(" h "/.gnupg)"
      print "write_file(" h "/.config/gcloud)"
      if (plat == "macos") {
        print "write_file(" h "/Library/Application Support/Google/Chrome)"
        print "write_file(" h "/Library/Application Support/Microsoft Edge)"
        print "write_file(" h "/Library/Application Support/Firefox/Profiles)"
        print "write_file(" h "/Library/Safari)"
        print "write_file(" h "/Library/Cookies)"
        print "write_file(" h "/Library/Keychains)"
      } else {
        print "write_file(" h "/.config/google-chrome)"
        print "write_file(" h "/.config/chromium)"
        print "write_file(" h "/.mozilla/firefox)"
      }
      skip = 1
      next
    }
    skip && /^# END_OS_PATHS/ {
      skip = 0
      next
    }
    !skip { print }
  ' "$perm_src" > "$adapter_dest/antigravity-permissions.resolved.txt"

  escaped_home="$(printf '%s' "$home_slash" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  SP_ESCAPED_HOME="$escaped_home" SP_PLAT="$platform" awk '
    function replace_home(line,    idx, out) {
      out = ""
      while ((idx = index(line, "__HOME__")) > 0) {
        out = out substr(line, 1, idx - 1) h
        line = substr(line, idx + 8)
      }
      return out line
    }
    BEGIN { h = ENVIRON["SP_ESCAPED_HOME"]; plat = ENVIRON["SP_PLAT"] }
    {
      sub(/\r$/, "")
      $0 = replace_home($0)
      if ($0 ~ /"write_file\([^"]*\/\.config\/gcloud\)"/) {
        sub(/"$/, "\",")
        print
        if (plat == "macos") {
          print "      \"read_file(" h "/Library/Application Support/Google/Chrome)\","
          print "      \"read_file(" h "/Library/Application Support/Microsoft Edge)\","
          print "      \"read_file(" h "/Library/Application Support/Firefox/Profiles)\","
          print "      \"read_file(" h "/Library/Safari)\","
          print "      \"read_file(" h "/Library/Cookies)\","
          print "      \"read_file(" h "/Library/Keychains)\","
          print "      \"write_file(" h "/Library/Application Support/Google/Chrome)\","
          print "      \"write_file(" h "/Library/Application Support/Microsoft Edge)\","
          print "      \"write_file(" h "/Library/Application Support/Firefox/Profiles)\","
          print "      \"write_file(" h "/Library/Safari)\","
          print "      \"write_file(" h "/Library/Cookies)\","
          print "      \"write_file(" h "/Library/Keychains)\""
        } else {
          print "      \"read_file(" h "/.config/google-chrome)\","
          print "      \"read_file(" h "/.config/chromium)\","
          print "      \"read_file(" h "/.mozilla/firefox)\","
          print "      \"write_file(" h "/.config/google-chrome)\","
          print "      \"write_file(" h "/.config/chromium)\","
          print "      \"write_file(" h "/.mozilla/firefox)\""
        }
        next
      }
      print
    }
  ' "$cli_src" > "$adapter_dest/antigravity-cli-settings.resolved.json"
}

if has_agent "antigravity"; then
  resolve_antigravity_templates
fi

# Remove ONLY obsolete files previously installed by this package (listed in manifest).
old_ifs="$IFS"
set -f
IFS="
"
for old_rel in $obsolete_managed; do
  [ -z "$old_rel" ] && continue
  case "$old_rel" in
    /*|*../*|*/..|..) continue ;;
  esac
  if [ -f "$adapter_dest/$old_rel" ]; then
    rm -f "$adapter_dest/$old_rel"
  fi
done
IFS="$old_ifs"
set +f

# Remove npm-mode subdirectory only if completely empty.
if [ -d "$adapter_dest/npm-mode" ]; then
  rmdir "$adapter_dest/npm-mode" 2>/dev/null || true
fi

# Write updated manifest of package-managed files.
{
  echo "# Managed by sp-supply-chain-guard install.sh. Only files listed here are updated/removed on reinstall."
  printf '%s\n' "$planned_managed" | sort -u
} > "$manifest_path"

# 5. Claude skill installation or stale-copy warning.
if has_agent "claude"; then
  backup_and_replace_dir "$core_source" "$claude_skill_dest" "claude-skill"
elif [ -e "$claude_skill_dest" ]; then
  echo "WARNING: Stale Claude skill copy detected at '$claude_skill_dest' while 'claude' is not selected." >&2
  echo "OpenCode also reads .claude/skills, so an outdated copy will trigger a SHA-256 mismatch (REJECT) during audit." >&2
  echo "Re-run with '--agents $normalized_agents,claude --force' to keep it updated, or remove it manually if unused." >&2
fi

echo "Installed core skill: $core_dest"
if [ "$backed_up" -eq 1 ]; then
  echo "Previous skill backup saved to: $backup_root"
fi
echo "Platform: $platform"
echo "Selected agents only: $normalized_agents"
echo "Package manager mode: $package_manager"
echo "Adapter snippets copied to: $adapter_dest (user-owned files preserved)"
echo "Always-on global rules snippet: $adapter_dest/$global_rules_rel"
echo "Next: audit existing skills before allowlisting anything:"
echo "node \"$core_dest/scripts/audit-existing-skills.mjs\" --agents $normalized_agents --out \"$HOME/.agents/audit\""
