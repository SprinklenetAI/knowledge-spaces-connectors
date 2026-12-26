#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

echo "Checking required repository files..."
for required in LICENSE NOTICE README.md package.json tsconfig.json docs/enterprise-vs-open-connectors.md; do
  [[ -f "$required" ]] || fail "Missing required file: $required"
done

echo "Checking for symlinks outside node_modules..."
if find . -path ./node_modules -prune -o -path ./.git -prune -o -type l -print | grep -q .; then
  fail "Symlinks are not permitted in this repository."
fi

echo "Checking for forbidden environment, key, or database files..."
if find . -path ./node_modules -prune -o -path ./.git -prune -o \( \
  -name '.env' -o -name '.env.*' -o -name '*.pem' -o -name '*.key' \
  -o -name '*.p12' -o -name '*.pfx' -o -name '*.sqlite' -o -name '*.sqlite3' \
\) -print | grep -q .; then
  fail "Sensitive runtime or key files found in repository working tree."
fi

if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Checking git index for build outputs or node_modules..."
  if git ls-files | grep -Eq '^(node_modules/|dist/)'; then
    fail "Tracked node_modules/ or dist/ files found in git index."
  fi
fi

echo "Checking package.json dependency hygiene..."
node -e '
  const fs = require("node:fs");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
    console.error("FAIL: Runtime dependencies must remain empty.");
    process.exit(1);
  }
  for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) {
    if (/^[~^]/.test(String(version))) {
      console.error(`FAIL: devDependency ${name} must use an exact version pin (got ${version}).`);
      process.exit(1);
    }
  }
'

echo "Checking prose, dash, and secret hygiene across source and documentation..."
node -e '
  const fs = require("node:fs");
  const path = require("node:path");

  const roots = ["README.md", "NOTICE", "docs", "src", "tests", "scripts", ".github"];
  const files = [];

  function walk(target) {
    if (!fs.existsSync(target)) return;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
      files.push(target);
      return;
    }
    for (const entry of fs.readdirSync(target)) {
      walk(path.join(target, entry));
    }
  }

  for (const root of roots) walk(root);

  const secretPatterns = [
    { name: "Live Knowledge Spaces API key", regex: /ks_live_[0-9a-fA-F]{16,}/ },
    { name: "PEM private key block", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { name: "GitHub personal access token", regex: /ghp_[A-Za-z0-9]{20,}/ },
    { name: "AWS access key", regex: /AKIA[0-9A-Z]{16}/ },
  ];

  const placeholderRegex = /\b(?:illustrative|sample|example|tbd|edtech)\b/i;

  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.includes("\u2014") || line.includes("\u2013")) {
        console.error(`FAIL: Disallowed em/en dash in ${file}:${i + 1}`);
        process.exit(1);
      }

      if (file !== "scripts/verify-clean.sh") {
        for (const check of secretPatterns) {
          if (check.regex.test(line)) {
            console.error(`FAIL: Potential secret (${check.name}) in ${file}:${i + 1}`);
            process.exit(1);
          }
        }
        if (placeholderRegex.test(line)) {
          console.error(`FAIL: Disallowed placeholder word in ${file}:${i + 1}: ${line.trim()}`);
          process.exit(1);
        }
      }
    }
  }
'

echo "PASS: Repository hygiene checks succeeded."
