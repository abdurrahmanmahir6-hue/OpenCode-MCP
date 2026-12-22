import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, "..")
const nodePath = process.execPath
const serverPath = path.join(root, "dist", "index.js")

if (!fs.existsSync(serverPath)) {
  console.error(`Build first: ${serverPath} does not exist. Run "npm run build".`)
  process.exit(1)
}

const home = os.homedir()
const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const results = []

function backup(file) {
  if (!fs.existsSync(file)) return
  const text = fs.readFileSync(file, "utf8")
  if (text.trim() === "") return
  const copy = `${file}.bak-${stamp}`
  fs.writeFileSync(copy, text, "utf8")
  results.push(`  backup: ${copy}`)
}

function readJson(file) {
  if (!fs.existsSync(file)) return {}
  const text = fs.readFileSync(file, "utf8").trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${error.message}`)
  }
}

function writeJsonMcpServer(file, entry, label) {
  backup(file)
  const data = readJson(file)
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error(`${file} does not contain a JSON object`)
  }
  data.mcpServers = { ...(data.mcpServers ?? {}), opencode: entry }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8")
  results.push(`${label}: ${file}`)
}

function writeCodexToml(file, { command, args, toolTimeoutSec }) {
  backup(file)
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : ""
  const kept = []
  let skipping = false
  for (const line of existing.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) skipping = /^\s*\[mcp_servers\.opencode\]\s*$/.test(line)
    if (!skipping) kept.push(line)
  }
  const block = [
    "[mcp_servers.opencode]",
    `command = '${command.replaceAll("'", "''")}'`,
    `args = [${args.map((arg) => `'${arg.replaceAll("'", "''")}'`).join(", ")}]`,
    "startup_timeout_sec = 60",
    `tool_timeout_sec = ${toolTimeoutSec}`,
    "enabled = true",
    "",
  ].join("\n")
  const body = `${kept.join("\n").replace(/\s+$/, "")}\n\n${block}`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, body, "utf8")
  results.push(`Codex CLI: ${file}`)
}

const stdio = { command: nodePath, args: [serverPath] }

/* Codex CLI */
writeCodexToml(path.join(home, ".codex", "config.toml"), {
  command: nodePath,
  args: [serverPath],
  toolTimeoutSec: 3600,
})

/* Claude Code (user scope) */
writeJsonMcpServer(
  path.join(home, ".claude.json"),
  { type: "stdio", ...stdio, timeout: 3_600_000 },
  "Claude Code",
)

/* Cursor (user/global scope) */
writeJsonMcpServer(path.join(home, ".cursor", "mcp.json"), { ...stdio }, "Cursor")

/* Antigravity / Gemini CLI */
writeJsonMcpServer(
  path.join(home, ".gemini", "config", "mcp_config.json"),
  { ...stdio, timeout: 3_600_000 },
  "Antigravity / Gemini CLI",
)

console.log(`opencode-mcp registered\n\n${results.join("\n")}\n`)
console.log(`command: ${nodePath}\nargs:    ${serverPath}\n`)
console.log("Restart each host (or reconnect its MCP servers) to pick up the new server.")
