#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { ask, createStandaloneSession, info, interrupt, listSessions, manageProject, models, providers, resolveSession, sendPrompt, status, truncate, transcript, } from "./opencode.js";
const SERVER_NAME = "opencode";
const SERVER_VERSION = "0.1.0";
/* ------------------------------------------------------------------ */
/* formatting                                                          */
/* ------------------------------------------------------------------ */
function money(value) {
    return `$${(value ?? 0).toFixed(4)}`;
}
function clock(ms) {
    if (!ms)
        return "?";
    const date = new Date(ms);
    return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 19)}`;
}
function metaLine(parts) {
    return parts
        .filter((entry) => entry[1] !== undefined && entry[1] !== "")
        .map(([key, value]) => `${key}: ${value}`)
        .join(" | ");
}
function renderAsk(result) {
    const header = metaLine([
        ["status", result.status],
        ["sessionId", result.sessionId],
        ["created", result.created ? "yes" : "no"],
        ["finish", result.status === "done" ? result.finish : undefined],
        ["steps", String(result.steps)],
        ["cost", "cost" in result ? money(result.cost) : undefined],
        ["agent", result.agent],
        ["model", result.model],
        ["directory", result.directory],
    ]);
    if (result.status === "blocked") {
        const pending = result.pending
            .map((request) => `- ${request.action}: ${request.resources.join(", ") || "*"}${request.message ? ` — ${request.message}` : ""}`)
            .join("\n");
        return [
            result.answer || "(no answer yet)",
            "",
            "---",
            header,
            "",
            "OpenCode is waiting for permission approval before it can continue:",
            pending,
            "",
            `Approve or deny it in OpenCode, or call opencode_ask again with onPermission set to "approve" or "reject", or opencode_status to check again.`,
        ].join("\n");
    }
    if (result.status === "timeout") {
        return [
            result.answer || "(no answer yet)",
            "",
            "---",
            header,
            `stillRunning: ${result.running ? "yes" : "no"}`,
            "",
            "The wait timed out before the run finished. OpenCode may still be working. Call opencode_status with this sessionId, or opencode_messages for the transcript, or opencode_interrupt to stop it.",
        ].join("\n");
    }
    return [result.answer || "(OpenCode finished without a text answer)", "", "---", header].join("\n");
}
function renderStatus(value) {
    const header = metaLine([
        ["sessionId", value.sessionId],
        ["running", value.running ? "yes" : "no"],
        ["outcome", value.outcome],
        ["agent", value.agent],
        ["model", value.model],
        ["steps", String(value.totalSteps)],
        ["cost", money(value.cost)],
    ]);
    const lines = [header];
    if (value.title)
        lines.push(`title: ${value.title}`);
    if (value.directory)
        lines.push(`directory: ${value.directory}`);
    if (value.lastFinish)
        lines.push(`lastFinish: ${value.lastFinish} (${clock(value.lastMessageAt)})`);
    if (value.pendingPermissions.length > 0) {
        lines.push("", "pending permissions:");
        for (const request of value.pendingPermissions) {
            lines.push(`- ${request.action}: ${request.resources.join(", ") || "*"}${request.message ? ` — ${request.message}` : ""}`);
        }
    }
    lines.push("", value.lastAnswer ? `last answer:\n${value.lastAnswer}` : "last answer: (none)");
    return lines.join("\n");
}
function renderTranscript(value) {
    const lines = [
        metaLine([
            ["sessionId", value.sessionId],
            ["title", value.title],
            ["returned", String(value.returned)],
            ["hasMore", value.hasMore ? "yes" : "no"],
        ]),
    ];
    if (value.directory)
        lines.push(`directory: ${value.directory}`);
    lines.push("");
    for (const entry of value.entries) {
        const time = clock(entry.at).slice(11);
        const text = "text" in entry && entry.text ? entry.text : "";
        lines.push(`[${time} ${entry.role}]${text ? ` ${text}` : ""}`);
        if ("tools" in entry && entry.tools?.length) {
            for (const tool of entry.tools)
                lines.push(`  · ${tool}`);
        }
    }
    return lines.join("\n");
}
function renderSessions(value) {
    const lines = [metaLine([["returned", String(value.returned)], ["hasMore", value.hasMore ? "yes" : "no"]]), ""];
    for (const session of value.sessions) {
        const title = session.title ? truncate(session.title, 60) : "(untitled)";
        const tail = metaLine([
            ["agent", session.agent],
            ["outcome", session.outcome],
            ["cost", money(session.cost)],
        ]);
        lines.push(`${session.id}  ${clock(session.updatedAt)}  ${title}  [${tail}]`);
        if (session.directory)
            lines.push(`  ${session.directory}`);
    }
    return lines.join("\n");
}
function renderProjects(value) {
    const lines = [];
    if (value.action !== "list") {
        lines.push(metaLine([
            ["action", value.action],
            ["project", value.project ? `${value.project.name} (${value.project.id})` : undefined],
            ["directory", value.directory],
            ["directoryCreated", value.directoryCreated ? "yes" : "no"],
            ["sessionId", value.sessionId],
            ["sessionCreated", value.sessionCreated ? "yes" : "no"],
        ]), "");
    }
    lines.push(`current project: ${value.current ? `${value.current.name ?? "(unnamed)"} — ${value.current.directory}` : "(none selected)"}`, `projects: ${value.projects.length}`, "");
    const shown = value.action === "list" ? value.projects : value.projects.slice(0, 5);
    for (const project of shown) {
        lines.push(`${project.current ? "* " : "  "}${project.id}  ${project.name}  [vcs: ${project.vcs ?? "none"}]`, `  ${project.directory}`);
    }
    if (shown.length < value.projects.length)
        lines.push(`  …and ${value.projects.length - shown.length} more (call with action "list" to see all)`);
    if (value.action === "create")
        lines.push("", `OpenCode project "${value.project?.name ?? value.directory}" is ready. Use opencode_ask without a directory to work in it, or opencode_project with action "select" to switch back to it later.`);
    return lines.join("\n");
}
function renderInfo(value) {
    const lines = [
        `OpenCode ${value.service.version} at ${value.service.url} (pid ${value.service.pid})`,
        `current project: ${value.currentProject ? `${value.currentProject.name ?? "(unnamed)"} — ${value.currentProject.directory}` : "(none selected)"}`,
        `default directory: ${value.defaultDirectory}`,
        `default model: ${value.defaultModel ?? "(unset)"}`,
        `permission policy: ${value.permissionPolicy}`,
        `wait timeout: ${value.timeoutSeconds}s`,
        `session state: ${value.stateFile}`,
        "",
        "agents:",
        ...value.agents.map((agent) => `- ${agent.id} (${agent.mode})${agent.description ? ` — ${agent.description}` : ""}`),
    ];
    return lines.join("\n");
}
/* ------------------------------------------------------------------ */
/* tool plumbing                                                       */
/* ------------------------------------------------------------------ */
function toolError(error) {
    const message = error instanceof Error ? error.message : String(error);
    const hint = /connect|ECONNREFUSED|fetch failed|service/i.test(message)
        ? "\n\nIs OpenCode running? Start the desktop app or TUI, or run `opencode serve --service`, then retry."
        : "";
    return {
        isError: true,
        content: [{ type: "text", text: `Error: ${message}${hint}` }],
    };
}
const directoryParam = z
    .string()
    .min(1)
    .optional()
    .describe("Absolute path of the project directory OpenCode should work in. Defaults to the server's working directory, which is usually the project the calling agent was started in.");
const sessionIdParam = z
    .string()
    .min(1)
    .optional()
    .describe("Existing OpenCode session ID (starts with `ses_`). Omit to reuse the remembered session for the directory or start a new one.");
const agentParam = z
    .string()
    .min(1)
    .optional()
    .describe('OpenCode agent to use for a new session, for example "build" (can edit files) or "plan" (read-only). Use opencode_info to list agents.');
const modelParam = z
    .string()
    .min(1)
    .optional()
    .describe('Model for a new session as "providerID/modelID", for example "anthropic/claude-sonnet-4". Optional "providerID/modelID#variant" selects a variant.');
const onPermissionParam = z
    .enum(["inherit", "approve", "reject"])
    .optional()
    .describe('What to do when OpenCode asks for permission mid-run. "inherit" (default) stops waiting and reports the request; "approve" answers allow-once; "reject" answers reject. Matching `deny` rules in OpenCode config are always enforced.');
const timeoutParam = z
    .number()
    .int()
    .min(5)
    .max(3600)
    .optional()
    .describe("How many seconds to wait for the run to finish before returning a timeout with partial output. Default 600.");
/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */
const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, {
    instructions: [
        "These tools drive a local OpenCode coding agent over its HTTP API, so the calling agent can hand work to OpenCode and read the result.",
        "Sessions are persistent per project directory: repeated opencode_ask calls without a sessionId continue the same conversation. Pass newSession=true to start clean, or pass sessionId to target a specific session.",
        "opencode_ask blocks until OpenCode finishes and returns the final answer in one call; use opencode_send plus opencode_status when the caller would rather not block.",
        "Use opencode_provider to list/select a provider, then opencode_model to list/select a model and one of its reasoning variants. These selections are remembered locally for new sessions; explicit model arguments on a call take precedence.",
        "Use opencode_project to list OpenCode projects, select the current project (by directory path or projectId, optionally selecting a session inside it), or create a new project at a local folder path — creating makes the folder if needed, registers it in OpenCode, selects it as current, and starts its first session. The selected project becomes the default directory for later calls that omit directory.",
        "OpenCode runs with its own agents, models, and permission rules from the user's OpenCode configuration. Runs may create, edit, and delete files in the target directory.",
    ].join(" "),
});
server.registerTool("opencode_ask", {
    title: "Ask OpenCode and wait",
    description: "Send a prompt to the local OpenCode coding agent and wait for the run to finish. Creates or reuses the persistent OpenCode session for the target directory, then returns OpenCode's final answer with sessionId, finish reason, step count and cost. Returns partial output plus a `status: timeout` footer if the run outlives timeoutSeconds; use opencode_status to poll after that. Does not stream intermediate tokens.",
    inputSchema: {
        prompt: z
            .string()
            .min(1)
            .describe("Message for the OpenCode agent. Plain natural language; OpenCode plans, edits files and runs commands with its own tools."),
        directory: directoryParam,
        sessionId: sessionIdParam,
        newSession: z.boolean().optional().describe("Start a fresh OpenCode session for this directory instead of continuing the remembered one."),
        agent: agentParam,
        model: modelParam,
        timeoutSeconds: timeoutParam,
        onPermission: onPermissionParam,
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const result = await ask({
            directory: args.directory,
            sessionId: args.sessionId,
            newSession: args.newSession,
            agent: args.agent,
            model: args.model,
        }, args.prompt, {
            timeoutMs: args.timeoutSeconds ? args.timeoutSeconds * 1000 : undefined,
            onPermission: args.onPermission,
        });
        return { content: [{ type: "text", text: renderAsk(result) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_send", {
    title: "Send prompt without waiting",
    description: "Queue a prompt for the local OpenCode coding agent and return immediately with the sessionId and messageId, without waiting for the run. Use opencode_status or opencode_messages to collect the result later, or opencode_ask when the answer is wanted in a single call. A send to a session that is already running is queued behind the current run.",
    inputSchema: {
        prompt: z.string().min(1).describe("Message for the OpenCode agent."),
        directory: directoryParam,
        sessionId: sessionIdParam,
        newSession: z.boolean().optional().describe("Start a fresh OpenCode session for this directory instead of continuing the remembered one."),
        agent: agentParam,
        model: modelParam,
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const resolved = await resolveSession({
            directory: args.directory,
            sessionId: args.sessionId,
            newSession: args.newSession,
            agent: args.agent,
            model: args.model,
        }, { persist: true });
        const sent = await sendPrompt(resolved.sessionId, args.prompt, { source: "opencode-mcp" });
        const text = metaLine([
            ["status", "queued"],
            ["sessionId", resolved.sessionId],
            ["messageId", sent.messageId],
            ["created", resolved.created ? "yes" : "no"],
            ["directory", resolved.directory],
        ]);
        return {
            content: [
                {
                    type: "text",
                    text: `${text}\n\nUse opencode_status with this sessionId to follow the run, or opencode_messages for the transcript.`,
                },
            ],
        };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_status", {
    title: "Get session status",
    description: "Report whether an OpenCode session is currently running, plus its latest assistant answer, finish reason, step count, cost and any pending permission requests. Read-only; use opencode_messages for the full transcript and opencode_interrupt to stop a run.",
    inputSchema: {
        sessionId: z.string().min(1).describe("OpenCode session ID (starts with `ses_`)."),
    },
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        return { content: [{ type: "text", text: renderStatus(await status(args.sessionId)) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_messages", {
    title: "Read session transcript",
    description: "Read the most recent messages of an OpenCode session in chronological order, with assistant text and a one-line summary of each tool call. Read-only; does not start or resume the agent. Use opencode_status for just the latest answer.",
    inputSchema: {
        sessionId: z.string().min(1).describe("OpenCode session ID (starts with `ses_`)."),
        limit: z.number().int().min(1).max(200).optional().describe("How many of the most recent messages to return. Default 30."),
        includeTools: z.boolean().optional().describe("Include a one-line summary of each tool call. Default true."),
        maxChars: z.number().int().min(200).max(50_000).optional().describe("Maximum characters of text per message before truncation. Default 4000."),
    },
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await transcript(args.sessionId, {
            limit: args.limit,
            includeTools: args.includeTools,
            maxChars: args.maxChars,
        });
        return { content: [{ type: "text", text: renderTranscript(value) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_sessions", {
    title: "List OpenCode sessions",
    description: "List recent OpenCode sessions, newest first, optionally filtered by directory or a case-insensitive title search. Returns id, title, directory, agent, outcome and cost so a sessionId can be reused with the other tools. Read-only.",
    inputSchema: {
        directory: z.string().min(1).optional().describe("Only sessions whose directory is exactly this absolute path."),
        search: z.string().min(1).optional().describe("Only sessions whose title contains this text, ignoring case."),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum sessions to return. Default 20."),
        includeArchived: z.boolean().optional().describe("Include archived sessions. Default false."),
    },
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        return { content: [{ type: "text", text: renderSessions(await listSessions(args)) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_new_session", {
    title: "Create OpenCode session",
    description: "Create a new OpenCode session for a directory and remember it as that directory's active session. Returns the new sessionId. Use this when a separate conversation is wanted up front; otherwise opencode_ask with newSession=true does the same thing implicitly.",
    inputSchema: {
        directory: directoryParam,
        title: z.string().min(1).optional().describe("Human-readable session title."),
        agent: agentParam,
        model: modelParam,
        remember: z.boolean().optional().describe("Remember this session as the directory's active session for later calls. Default true."),
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await createStandaloneSession({
            directory: args.directory,
            title: args.title,
            agent: args.agent,
            model: args.model,
            newSession: args.remember !== false,
        });
        const text = metaLine([
            ["sessionId", value.sessionId],
            ["directory", value.directory],
            ["agent", value.session.agent],
            ["model", value.session.model ? `${value.session.model.providerID}/${value.session.model.id}` : undefined],
            ["remembered", args.remember === false ? "no" : "yes"],
        ]);
        return { content: [{ type: "text", text }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_interrupt", {
    title: "Interrupt OpenCode run",
    description: "Stop the OpenCode agent if it is currently running in a session, and report whether anything was interrupted. Already-finished work is kept; this does not delete the session or its history.",
    inputSchema: {
        sessionId: z.string().min(1).describe("OpenCode session ID (starts with `ses_`)."),
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await interrupt(args.sessionId);
        return {
            content: [
                {
                    type: "text",
                    text: value.interrupted
                        ? `Interrupted the running agent in ${value.sessionId}.`
                        : `Nothing was running in ${value.sessionId}; the agent is idle.`,
                },
            ],
        };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_provider", {
    title: "Select OpenCode provider",
    description: "List the configured OpenCode providers and show the currently selected provider, or select one by providerID. Provider selection is saved locally and applies to model choices for new sessions. Selecting a provider clears the saved model choice. Read-only when providerID is omitted.",
    inputSchema: {
        providerID: z.string().min(1).optional().describe("Provider ID to select. Omit to list providers and see the current selection."),
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await providers(args.providerID);
        return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_model", {
    title: "Select OpenCode model",
    description: "List available chat models for the selected provider, including each model's available reasoning variants, or select a model and optional reasoning level by modelID and reasoningLevel. The choice is saved locally and used for new sessions unless a call supplies its own model. Call opencode_provider first to change providers.",
    inputSchema: {
        modelID: z.string().min(1).optional().describe("Model ID to select (or providerID/modelID). Omit to list available models."),
        reasoningLevel: z.string().min(1).optional().describe("Reasoning variant ID reported for this model, such as high or low. Omit to use the model's default reasoning behavior."),
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await models(args.modelID, args.reasoningLevel);
        return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_project", {
    title: "List, select, or create an OpenCode project",
    description: 'Manage projects in OpenCode. With action "list" (or no arguments) it lists every project OpenCode knows and shows which one is currently selected. With action "select" it makes an existing project current: pass its absolute directory path or projectId, and optionally a sessionId to make that session the current one inside the project (otherwise the remembered session is reused, or a new one is created when createSession is not false). With action "create" and directory set to an absolute local folder path, it creates that folder if needed, registers it as a project in OpenCode, selects it as the current project, and starts its first session. The selected project becomes the default directory for later opencode_ask/opencode_send/opencode_new_session calls that omit directory.',
    inputSchema: {
        action: z
            .enum(["list", "select", "create"])
            .optional()
            .describe('What to do. "list" (default) lists projects and the current selection. "select" switches the current project/session. "create" makes a new project at directory.'),
        directory: z
            .string()
            .min(1)
            .optional()
            .describe('Absolute local folder path. Required for action "create" (created on disk if missing); identifies the project for action "select" when projectId is not given.'),
        projectId: z.string().min(1).optional().describe("OpenCode project ID to select, as returned by action \"list\". Alternative to directory for \"select\"."),
        sessionId: z
            .string()
            .min(1)
            .optional()
            .describe("Session inside the selected/created project to make current (starts with `ses_`). Must belong to that project. Omit to reuse the remembered session or start a new one."),
        name: z.string().min(1).optional().describe("Display name for the project. Defaults to the folder name. Applies on create/select via OpenCode's project update."),
        newSession: z.boolean().optional().describe("Start a fresh session in the project instead of reusing its remembered current session. Default false."),
        createSession: z
            .boolean()
            .optional()
            .describe('For "select": when false, only switch the current-project pointer and never create a session. Default true (a remembered session is reused if one exists). Ignored for "create", which always ensures a session so OpenCode registers the project.'),
        title: z.string().min(1).optional().describe("Title for a newly created session in this project."),
        agent: agentParam,
        model: modelParam,
    },
    annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async (args) => {
    try {
        const value = await manageProject({
            action: args.action,
            directory: args.directory,
            projectId: args.projectId,
            sessionId: args.sessionId,
            name: args.name,
            newSession: args.newSession,
            createSession: args.createSession,
            title: args.title,
            agent: args.agent,
            model: args.model,
        });
        return { content: [{ type: "text", text: renderProjects(value) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
server.registerTool("opencode_info", {
    title: "Describe OpenCode connection",
    description: "Return the connected OpenCode service URL and version, the default working directory, the default model, and the available agents. Use it to check connectivity and to discover valid agent names before creating a session. Read-only.",
    inputSchema: {},
    annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
    },
}, async () => {
    try {
        return { content: [{ type: "text", text: renderInfo(await info()) }] };
    }
    catch (error) {
        return toolError(error);
    }
});
/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */
async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write(`opencode-mcp ${SERVER_VERSION}: stdio ready (cwd ${process.cwd()})\n`);
}
main().catch((error) => {
    process.stderr.write(`opencode-mcp failed to start: ${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
});
