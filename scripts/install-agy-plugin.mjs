#!/usr/bin/env node
/**
 * Installs the lightweight Virtual Gemini Antigravity plugin bundle
 * into ~/.gemini/config/plugins/virtual-gemini (without copying node_modules or Rust build artifacts).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "virtual-gemini");

const entries = [
  "plugin.json",
  "hooks.json",
  "README.md",
  "assets/logo.png",
  "scripts/agy-hook.mjs",
  "skills/virtual-gemini/SKILL.md",
  "rules/AGENTS.md",
];

fs.mkdirSync(targetDir, { recursive: true });

for (const rel of entries) {
  const src = path.join(repoRoot, rel);
  const dst = path.join(targetDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

console.log(`Installed Virtual Gemini Antigravity plugin -> ${targetDir}`);
console.log("Restart or open Antigravity Customizations to manage the plugin.");
