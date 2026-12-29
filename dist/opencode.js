import fs from "node:fs";
import path from "node:path";
import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";
import { currentProject, forgetSession, rememberSession, rememberedSession, selectCurrentProject, selectModel, selectProvider, selectedModel, selectedProvider, stateLocation, } from "./state.js";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function defaultDirectory() {
    if (!process.env.OPENCODE_MCP_CWD) {
        const selected = currentProject();
        if (selected?.directory)
            return path.resolve(selected.directory);
    }
    return path.resolve(process.env.OPENCODE_MCP_CWD ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
}
export function defaultTimeoutMs() {
    const raw = Number(process.env.OPENCODE_MCP_TIMEOUT_SECONDS);
    return Number.isFinite(raw) && raw > 0 ? raw * 1000 : 600_000;
}
export function defaultPermissionPolicy() {
    const raw = process.env.OPENCODE_MCP_PERMISSION_POLICY;
    return raw === "approve" || raw === "reject" ? raw : "inherit";
}
export async function providers(selection) {
    return withClient(async (client) => {
        const result = await client.provider.list();
        if (selection) {
            const provider = result.data.find((item) => item.id === selection);
            if (!provider)
                throw new Error(`Unknown provider "${selection}". Call opencode_provider without providerID to list available providers.`);
            selectProvider(provider.id);
            return { selected: provider.id, providers: result.data.map((item) => ({ id: item.id, name: item.name, activation: item.activation, selected: item.id === provider.id })) };
        }
        const current = selectedProvider();
        return { selected: current, providers: result.data.map((item) => ({ id: item.id, name: item.name, activation: item.activation, selected: item.id === current })) };
    });
}
export async function models(selection, reasoningLevel) {
    return withClient(async (client) => {
        const providerID = selectedProvider();
        const result = await client.model.list({ types: ["chat"] });
        const available = result.data.filter((item) => item.enabled && (!providerID || item.providerID === providerID));
        if (selection) {
            const model = available.find((item) => item.id === selection || `${item.providerID}/${item.id}` === selection);
            if (!model) {
                throw new Error(`Unknown or unavailable model "${selection}"${providerID ? ` for provider "${providerID}"` : ""}. Call opencode_model without modelID to list available models.`);
            }
            if (reasoningLevel && !model.variants.some((variant) => variant.id === reasoningLevel)) {
                throw new Error(`Unsupported reasoning level "${reasoningLevel}" for ${model.providerID}/${model.id}. Available levels: ${model.variants.map((variant) => variant.id).join(", ") || "none"}.`);
            }
            const chosen = `${model.providerID}/${model.id}${reasoningLevel ? `#${reasoningLevel}` : ""}`;
            selectModel(chosen);
            return {
                selected: chosen,
                providerID: model.providerID,
                models: available.map((item) => ({ id: item.id, name: item.name, providerID: item.providerID, variants: item.variants.map((variant) => variant.id), selected: item.id === model.id })),
            };
        }
        return {
            selected: selectedModel(),
            providerID,
            models: available.map((item) => ({ id: item.id, name: item.name, providerID: item.providerID, variants: item.variants.map((variant) => variant.id), selected: selectedModel()?.startsWith(`${item.providerID}/${item.id}`) ?? false })),
        };
    });
}
/* ------------------------------------------------------------------ */
/* service connection                                                  */
/* ------------------------------------------------------------------ */
let cached = null;
async function connection(force = false) {
    if (!force && cached && Date.now() - cached.at < 30_000)
        return cached;
    let endpoint;
    try {
        endpoint = await Service.discover();
    }
    catch (error) {
        if (process.env.OPENCODE_MCP_NO_LAUNCH === "1")
            throw error;
    }
    if (!endpoint) {
        if (process.env.OPENCODE_MCP_NO_LAUNCH === "1") {
            throw new Error("No running OpenCode service was found and OPENCODE_MCP_NO_LAUNCH=1 forbids starting one.");
        }
        endpoint = await Service.ensure();
    }
    cached = {
        url: endpoint.url,
        headers: Service.headers(endpoint),
        at: Date.now(),
    };
    return cached;
}
function make(connection) {
    return OpenCode.make({ baseUrl: connection.url, headers: connection.headers });
}
function tagOf(error) {
    const e = error;
    if (!e)
        return undefined;
    return (e._tag ?? e.error?._tag);
}
export function isUnauthorized(error) {
    if (tagOf(error) === "UnauthorizedError")
        return true;
    const status = error?.status;
    return status === 401;
}
export function isNotFound(error) {
    const tag = tagOf(error);
    if (tag === "SessionNotFoundError" || tag === "LocationNotFoundError")
        return true;
    return error?.status === 404;
}
/** Run a client call, re-discovering the service once if the bearer token rotated. */
export async function withClient(fn) {
    const current = await connection();
    try {
        return await fn(make(current));
    }
    catch (error) {
        if (!isUnauthorized(error))
            throw error;
        const refreshed = await connection(true);
        return await fn(make(refreshed));
    }
}
export async function serviceSummary() {
    const { url } = await connection();
    const info = await withClient((client) => client.server.info());
    return { url, version: info.version, pid: info.pid, hostname: info.hostname };
}
function parseModel(model) {
    if (!model)
        return null;
    const slash = model.indexOf("/");
    if (slash <= 0 || slash === model.length - 1) {
        throw new Error(`Invalid model "${model}". Use "providerID/modelID", for example "anthropic/claude-sonnet-4".`);
    }
    const providerID = model.slice(0, slash);
    const rest = model.slice(slash + 1);
    const hash = rest.indexOf("#");
    if (hash === -1)
        return { providerID, id: rest };
    return { providerID, id: rest.slice(0, hash), variant: rest.slice(hash + 1) };
}
async function createSession(client, target, directory) {
    const agent = target.agent ?? process.env.OPENCODE_MCP_DEFAULT_AGENT;
    const model = parseModel(target.model ?? selectedModel() ?? process.env.OPENCODE_MCP_DEFAULT_MODEL);
    return client.session.create({
        title: target.title ?? null,
        agent: agent ?? null,
        model,
        location: { directory },
    });
}
async function sessionExists(client, sessionId) {
    try {
        return await client.session.get({ sessionID: sessionId });
    }
    catch (error) {
        if (isNotFound(error))
            return null;
        throw error;
    }
}
/**
 * Resolve the session a tool call should use: an explicit sessionId, the
 * remembered session for the directory, or a fresh one.
 */
export async function resolveSession(target, options) {
    return withClient(async (client) => {
        if (target.sessionId) {
            const session = await sessionExists(client, target.sessionId);
            if (!session) {
                throw new Error(`OpenCode session ${target.sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
            }
            return {
                sessionId: session.id,
                directory: session.location?.directory ?? target.directory ?? defaultDirectory(),
                session,
                created: false,
            };
        }
        const directory = path.resolve(target.directory ?? defaultDirectory());
        const remembered = target.newSession ? undefined : rememberedSession(directory);
        if (remembered) {
            const session = await sessionExists(client, remembered);
            if (session) {
                return { sessionId: session.id, directory, session, created: false };
            }
            forgetSession(directory);
        }
        const session = await createSession(client, target, directory);
        if (options.persist)
            rememberSession(directory, session.id);
        return { sessionId: session.id, directory, session, created: true };
    });
}
export async function createStandaloneSession(target) {
    return withClient(async (client) => {
        const directory = path.resolve(target.directory ?? defaultDirectory());
        const session = await createSession(client, target, directory);
        if (target.newSession !== false)
            rememberSession(directory, session.id);
        return { sessionId: session.id, directory, session, created: true };
    });
}
/* ------------------------------------------------------------------ */
/* reading a run                                                       */
/* ------------------------------------------------------------------ */
function assistantText(message) {
    return message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim();
}
function describeTool(part) {
    const input = part.state.input ?? {};
    const hintFields = ["command", "filePath", "path", "pattern", "query", "description", "url"];
    const hint = hintFields
        .map((field) => (typeof input[field] === "string" ? `${field}=${String(input[field])}` : null))
        .filter(Boolean)
        .slice(0, 2)
        .join(" ");
    const status = part.state.status ?? "unknown";
    return hint ? `${part.name} (${status}) ${truncate(hint, 160)}` : `${part.name} (${status})`;
}
export function truncate(value, limit) {
    if (value.length <= limit)
        return value;
    return `${value.slice(0, Math.max(0, limit - 1))}…`;
}
async function readRun(client, sessionId, promptId, promptAt) {
    const page = await client.message.list({ sessionID: sessionId, limit: 60, order: "desc" });
    const chronological = [...page.data].reverse();
    const index = chronological.findIndex((message) => message.id === promptId);
    const after = index >= 0
        ? chronological.slice(index + 1)
        : chronological.filter((message) => message.time.created >= promptAt);
    const assistant = after.filter((message) => message.type === "assistant");
    if (assistant.length === 0)
        return { steps: 0, answer: "", cost: 0, complete: false };
    const last = assistant[assistant.length - 1];
    const withText = assistant.filter((message) => assistantText(message).length > 0);
    const answer = withText.length > 0 ? assistantText(withText[withText.length - 1]) : "";
    const cost = assistant.reduce((total, message) => total + (message.cost ?? 0), 0);
    return {
        steps: assistant.length,
        answer,
        finish: last.finish,
        assistantId: last.id,
        cost,
        tokens: last.tokens,
        complete: last.finish !== undefined,
    };
}
async function sessionRunning(client, sessionId) {
    try {
        const active = await client.session.active();
        return active[sessionId] !== undefined;
    }
    catch {
        return false;
    }
}
function isTimeoutOrAbort(error) {
    const name = error?.name;
    if (name === "AbortError" || name === "TimeoutError")
        return true;
    const message = String(error?.message ?? "");
    return /abort|timeout|cancell?ed/i.test(message);
}
export async function sendPrompt(sessionId, text, metadata) {
    return withClient(async (client) => {
        const sent = await client.session.prompt({ sessionID: sessionId, text, metadata });
        return { messageId: sent.id, createdAt: sent.time.created };
    });
}
export async function runAndWait(sessionId, promptId, promptAt, options = {}) {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs();
    const policy = options.onPermission ?? defaultPermissionPolicy();
    const deadline = Date.now() + timeoutMs;
    let snapshot = { steps: 0, answer: "", cost: 0, complete: false };
    while (Date.now() < deadline) {
        const outcome = await withClient(async (client) => {
            const pending = await client.permission.list({ sessionID: sessionId }).catch(() => []);
            if (pending.length > 0) {
                const mapped = pending.map((request) => ({
                    id: request.id,
                    action: request.action,
                    resources: request.resources,
                    message: request.message,
                }));
                if (policy === "approve" || policy === "reject") {
                    const decision = policy === "approve" ? "once" : "reject";
                    for (const request of pending) {
                        await client.permission.reply({ sessionID: sessionId, requestID: request.id, decision });
                    }
                }
                else {
                    return { result: { status: "blocked", answer: snapshot.answer, steps: snapshot.steps, pending: mapped } };
                }
            }
            const slice = Math.min(2500, Math.max(500, deadline - Date.now()));
            const started = Date.now();
            try {
                await client.session.wait({ sessionID: sessionId }, { signal: AbortSignal.timeout(slice) });
            }
            catch (error) {
                if (!isTimeoutOrAbort(error))
                    throw error;
            }
            if (Date.now() - started < 150)
                await sleep(200);
            snapshot = await readRun(client, sessionId, promptId, promptAt);
            const running = await sessionRunning(client, sessionId);
            if (!running && snapshot.complete) {
                if (snapshot.finish === "tool-calls") {
                    await sleep(1000);
                    const retry = await readRun(client, sessionId, promptId, promptAt);
                    if (retry.steps > snapshot.steps) {
                        snapshot = retry;
                        return null;
                    }
                    snapshot = retry;
                }
                return {
                    result: {
                        status: "done",
                        answer: snapshot.answer,
                        steps: snapshot.steps,
                        finish: snapshot.finish,
                        assistantId: snapshot.assistantId,
                        cost: snapshot.cost,
                        tokens: snapshot.tokens,
                    },
                };
            }
            return null;
        });
        if (outcome?.result)
            return outcome.result;
    }
    const running = await withClient((client) => sessionRunning(client, sessionId));
    return { status: "timeout", answer: snapshot.answer, steps: snapshot.steps, running };
}
export async function ask(target, prompt, options = {}) {
    const resolved = await resolveSession(target, { persist: true });
    const sent = await sendPrompt(resolved.sessionId, prompt, { source: "opencode-mcp" });
    const run = await runAndWait(resolved.sessionId, sent.messageId, sent.createdAt, options);
    return {
        ...run,
        sessionId: resolved.sessionId,
        directory: resolved.directory,
        created: resolved.created,
        messageId: sent.messageId,
        model: resolved.session.model ? `${resolved.session.model.providerID}/${resolved.session.model.id}` : undefined,
        agent: resolved.session.agent,
    };
}
export async function status(sessionId) {
    return withClient(async (client) => {
        const session = await sessionExists(client, sessionId);
        if (!session)
            throw new Error(`OpenCode session ${sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
        const page = await client.message.list({ sessionID: sessionId, limit: 200, order: "desc" });
        const assistant = page.data.filter((message) => message.type === "assistant");
        const last = assistant[0];
        const pending = await client.permission.list({ sessionID: sessionId }).catch(() => []);
        const running = await sessionRunning(client, sessionId);
        return {
            sessionId,
            directory: session.location?.directory,
            running,
            outcome: session.outcome,
            title: session.title,
            agent: session.agent,
            model: session.model ? `${session.model.providerID}/${session.model.id}` : undefined,
            cost: session.cost ?? 0,
            lastAnswer: last ? assistantText(last) : "",
            lastFinish: last?.finish,
            lastMessageAt: last?.time.created,
            pendingPermissions: pending.map((request) => ({
                id: request.id,
                action: request.action,
                resources: request.resources,
                message: request.message,
            })),
            totalSteps: assistant.length,
        };
    });
}
export async function transcript(sessionId, options = {}) {
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 200);
    const maxChars = Math.min(Math.max(options.maxChars ?? 4000, 200), 50_000);
    const includeTools = options.includeTools ?? true;
    return withClient(async (client) => {
        const session = await sessionExists(client, sessionId);
        if (!session)
            throw new Error(`OpenCode session ${sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
        const page = await client.message.list({ sessionID: sessionId, limit, order: "desc" });
        const chronological = [...page.data].reverse();
        const entries = chronological.map((message) => {
            const base = { id: message.id, at: message.time.created, role: message.type };
            if (message.type === "assistant") {
                const tools = message.content
                    .filter((part) => part.type === "tool")
                    .map(describeTool);
                return {
                    ...base,
                    text: truncate(assistantText(message), maxChars),
                    finish: message.finish,
                    tools: includeTools ? tools : undefined,
                };
            }
            if (message.type === "user")
                return { ...base, text: truncate(message.text, maxChars) };
            if (message.type === "system")
                return { ...base, text: truncate(message.text, maxChars) };
            if (message.type === "shell")
                return { ...base, text: `${message.command} (${message.status})` };
            return { ...base };
        });
        return {
            sessionId,
            directory: session.location?.directory,
            title: session.title,
            returned: entries.length,
            hasMore: page.cursor?.next != null,
            entries,
        };
    });
}
export async function listSessions(options) {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    return withClient(async (client) => {
        const page = await client.session.list({
            limit,
            order: "desc",
            search: options.search,
            directory: options.directory ? path.resolve(options.directory) : undefined,
            archived: options.includeArchived ? undefined : false,
        });
        return {
            returned: page.data.length,
            hasMore: page.cursor?.next != null,
            sessions: page.data.map((session) => ({
                id: session.id,
                title: session.title,
                directory: session.location?.directory,
                agent: session.agent,
                model: session.model ? `${session.model.providerID}/${session.model.id}` : undefined,
                updatedAt: session.time.updated,
                outcome: session.outcome,
                cost: session.cost,
            })),
        };
    });
}
function samePath(a, b) {
    const normal = (value) => {
        let resolved = path.resolve(value);
        try {
            resolved = fs.realpathSync(resolved);
        }
        catch {
            // path may not exist yet; compare the resolved form
        }
        return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    };
    return normal(a) === normal(b);
}
function mapProject(project) {
    const selected = currentProject();
    return {
        id: project.id,
        name: project.name ?? path.basename(project.canonical),
        directory: project.canonical,
        vcs: typeof project.vcs === "string" ? project.vcs : undefined,
        updatedAt: project.time?.active ?? project.time?.updated,
        current: Boolean(selected && (selected.projectId === project.id || samePath(selected.directory, project.canonical))),
    };
}
export async function listProjects() {
    return withClient(async (client) => {
        const result = await client.project.list();
        const projects = result
            .map(mapProject)
            .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        return { action: "list", current: currentProject() ?? null, projects };
    });
}
/**
 * Select or create a project. OpenCode has no project-create endpoint: a
 * project is registered when a session is created in its directory, so
 * creating the local folder and then a session makes the project appear
 * in OpenCode. Selecting also picks the project's current session
 * (remembered, explicit, or newly created).
 */
export async function manageProject(target) {
    const action = target.action ?? "list";
    if (action === "list" && !target.directory && !target.projectId && !target.sessionId)
        return listProjects();
    return withClient(async (client) => {
        // Resolve the target directory.
        let directory;
        let knownProject;
        const listed = async () => client.project.list();
        if (target.projectId) {
            knownProject = (await listed()).find((project) => project.id === target.projectId);
            if (!knownProject)
                throw new Error(`OpenCode project ${target.projectId} does not exist. Call opencode_project with action "list" to see projects.`);
            directory = knownProject.canonical;
        }
        else if (target.directory) {
            directory = path.resolve(target.directory);
        }
        else if (target.sessionId) {
            const session = await sessionExists(client, target.sessionId);
            if (!session)
                throw new Error(`OpenCode session ${target.sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
            directory = session.location?.directory;
            if (!directory)
                throw new Error(`Could not determine the directory of session ${target.sessionId}. Pass directory explicitly.`);
        }
        else {
            directory = currentProject()?.directory ?? defaultDirectory();
        }
        // Create the local folder for "create"; require it to exist otherwise.
        const existedBefore = fs.existsSync(directory);
        if (existedBefore && !fs.statSync(directory).isDirectory()) {
            throw new Error(`Path ${directory} exists but is not a directory.`);
        }
        let directoryCreated = false;
        if (!existedBefore) {
            if (action !== "create") {
                throw new Error(`Directory ${directory} does not exist. Use opencode_project with action "create" to create it as a new project.`);
            }
            fs.mkdirSync(directory, { recursive: true });
            directoryCreated = true;
        }
        knownProject ??= (await listed()).find((project) => samePath(project.canonical, directory));
        // Pick the session for this project.
        const ensureSession = action === "create" ? true : target.createSession !== false;
        let session;
        let sessionCreated = false;
        if (target.sessionId) {
            session = (await sessionExists(client, target.sessionId)) ?? undefined;
            if (!session)
                throw new Error(`OpenCode session ${target.sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
            const belongsHere = (knownProject && session.projectID === knownProject.id) ||
                (session.location?.directory && samePath(session.location.directory, directory));
            if (!belongsHere) {
                throw new Error(`Session ${target.sessionId} does not belong to project ${directory}. Pass a sessionId from this project, or omit sessionId to use its current session.`);
            }
            rememberSession(directory, session.id);
        }
        else if (ensureSession) {
            const remembered = target.newSession ? undefined : rememberedSession(directory);
            if (remembered) {
                session = (await sessionExists(client, remembered)) ?? undefined;
                if (!session)
                    forgetSession(directory);
            }
            if (!session) {
                session = await createSession(client, { title: target.title, agent: target.agent, model: target.model }, directory);
                sessionCreated = true;
                rememberSession(directory, session.id);
            }
        }
        else {
            const remembered = rememberedSession(directory);
            if (remembered)
                session = (await sessionExists(client, remembered)) ?? undefined;
        }
        // A session in the directory registers the project in OpenCode.
        if (session) {
            knownProject =
                (await listed()).find((project) => project.id === session.projectID) ??
                    (await listed()).find((project) => samePath(project.canonical, directory));
        }
        const name = target.name ?? path.basename(directory);
        if (knownProject && target.name && knownProject.name !== target.name) {
            knownProject = await client.project.update({ projectID: knownProject.id, name: target.name });
        }
        const projectDirectory = knownProject?.canonical ?? directory;
        selectCurrentProject({
            directory: projectDirectory,
            projectId: knownProject?.id ?? session?.projectID,
            name: knownProject?.name ?? name,
        });
        const projects = (await listed()).map(mapProject).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
        return {
            action,
            current: currentProject() ?? null,
            projects,
            project: knownProject ? mapProject(knownProject) : undefined,
            directory: projectDirectory,
            sessionId: session?.id,
            sessionCreated,
            directoryCreated,
        };
    });
}
/* ------------------------------------------------------------------ */
/* control                                                             */
/* ------------------------------------------------------------------ */
export async function interrupt(sessionId) {
    return withClient(async (client) => {
        const session = await sessionExists(client, sessionId);
        if (!session)
            throw new Error(`OpenCode session ${sessionId} does not exist. Call opencode_sessions to list valid sessions.`);
        const response = await client.session.interrupt({ sessionID: sessionId });
        return { sessionId, interrupted: response.interrupted };
    });
}
export async function info() {
    return withClient(async (client) => {
        const server = await client.server.info();
        const directory = defaultDirectory();
        const [model, agents] = await Promise.all([
            client.model.default().catch(() => null),
            client.agent.list().catch(() => null),
        ]);
        return {
            service: { url: (await connection()).url, version: server.version, pid: server.pid },
            defaultDirectory: directory,
            defaultModel: selectedModel() ??
                process.env.OPENCODE_MCP_DEFAULT_MODEL ??
                (model?.data ? `${model.data.providerID}/${model.data.id}` : null),
            agents: (agents?.data ?? []).map((agent) => ({
                id: agent.id,
                mode: agent.mode,
                description: agent.description,
            })),
            stateFile: stateLocation(),
            currentProject: currentProject() ?? null,
            permissionPolicy: defaultPermissionPolicy(),
            timeoutSeconds: Math.round(defaultTimeoutMs() / 1000),
        };
    });
}
