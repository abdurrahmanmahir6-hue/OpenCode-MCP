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
const client = new Client({ name: "smoke2", version: "0.0.0" })
await client.connect(transport)

const show = (label, result) => {
  const text = result.content?.find((part) => part.type === "text")?.text ?? JSON.stringify(result)
  console.log(`\n=== ${label}${result.isError ? " (ERROR)" : ""}\n${text}`)
  return text
}

show("info", await client.callTool({ name: "opencode_info", arguments: {} }, undefined, { timeout: 60_000 }))

const sent = show(
  "send",
  await client.callTool(
    {
      name: "opencode_send",
      arguments: {
        prompt: "Write a numbered list from 1 to 200, one item per line, each line with a short sentence about that number. Do not use tools.",
        directory: dir,
        newSession: true,
      },
    },
    undefined,
    { timeout: 60_000 },
  ),
)

const sessionId = /sessionId: (\S+)/.exec(sent)?.[1]
console.log("sessionId:", sessionId)

show("status-immediately", await client.callTool({ name: "opencode_status", arguments: { sessionId } }, undefined, { timeout: 60_000 }))

show("interrupt", await client.callTool({ name: "opencode_interrupt", arguments: { sessionId } }, undefined, { timeout: 60_000 }))

show("status-after", await client.callTool({ name: "opencode_status", arguments: { sessionId } }, undefined, { timeout: 60_000 }))

// A blocking call must return a timeout footer instead of hanging forever.
show(
  "ask-timeout",
  await client.callTool(
    {
      name: "opencode_ask",
      arguments: {
        prompt: "Write a 500 word essay about the history of the compiler, then a second 500 word essay about operating systems. Do not use tools.",
        directory: dir,
        timeoutSeconds: 5,
      },
    },
    undefined,
    { timeout: 120_000 },
  ),
)

await client.close()
