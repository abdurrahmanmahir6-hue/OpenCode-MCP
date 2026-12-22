import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import os from "node:os"
import path from "node:path"
import fs from "node:fs"

const dir = path.join(os.tmpdir(), "opencode-mcp-smoke")
fs.mkdirSync(dir, { recursive: true })

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/index.js"],
  cwd: process.cwd(),
  stderr: "inherit",
})

const client = new Client({ name: "smoke", version: "0.0.0" })
await client.connect(transport)

const { tools } = await client.listTools()
console.log("TOOLS:", tools.map((tool) => tool.name).join(", "))
console.log("ANNOTATIONS:", JSON.stringify(tools.find((t) => t.name === "opencode_ask")?.annotations))

const show = (label, result) => {
  const text = result.content?.find((part) => part.type === "text")?.text ?? JSON.stringify(result)
  console.log(`\n=== ${label}${result.isError ? " (ERROR)" : ""}\n${text}`)
}

show("info", await client.callTool({ name: "opencode_info", arguments: {} }, undefined, { timeout: 60_000 }))

show(
  "new_session",
  await client.callTool(
    { name: "opencode_new_session", arguments: { directory: dir, title: "smoke test" } },
    undefined,
    { timeout: 60_000 },
  ),
)

show(
  "ask",
  await client.callTool(
    {
      name: "opencode_ask",
      arguments: {
        prompt: "Reply with exactly one word: HANDOFF-OK. Do not use any tools.",
        directory: dir,
        newSession: true,
        timeoutSeconds: 120,
      },
    },
    undefined,
    { timeout: 180_000 },
  ),
)

show(
  "status",
  await client.callTool(
    { name: "opencode_status", arguments: { sessionId: JSON.parse(await sessionId(dir)) } },
    undefined,
    { timeout: 60_000 },
  ),
)

show(
  "sessions",
  await client.callTool({ name: "opencode_sessions", arguments: { directory: dir } }, undefined, { timeout: 60_000 }),
)

show(
  "messages",
  await client.callTool(
    { name: "opencode_messages", arguments: { sessionId: JSON.parse(await sessionId(dir)), limit: 10 } },
    undefined,
    { timeout: 60_000 },
  ),
)

async function sessionId(directory) {
  const stateFile = path.join(process.env.LOCALAPPDATA ?? os.homedir(), "opencode-mcp", "sessions.json")
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"))
  const key = path.resolve(directory).toLowerCase()
  return JSON.stringify(state.sessions[key].sessionId)
}

await client.close()
