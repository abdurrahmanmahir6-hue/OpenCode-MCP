import fs from "node:fs";
import path from "node:path";
import os from "node:os";
function stateDir() {
    if (process.env.OPENCODE_MCP_HOME)
        return process.env.OPENCODE_MCP_HOME;
    if (process.env.LOCALAPPDATA)
        return path.join(process.env.LOCALAPPDATA, "opencode-mcp");
    if (process.env.XDG_STATE_HOME)
        return path.join(process.env.XDG_STATE_HOME, "opencode-mcp");
    return path.join(os.homedir(), ".opencode-mcp");
}
const statePath = path.join(stateDir(), "sessions.json");
function load() {
    try {
        const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
        if (parsed?.version === 1 && parsed.sessions && typeof parsed.sessions === "object")
            return parsed;
    }
    catch {
        // missing or corrupt state is not fatal
    }
    return { version: 1, sessions: {} };
}
function save(state) {
    try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        const tmp = `${statePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
        fs.renameSync(tmp, statePath);
    }
    catch (error) {
        process.stderr.write(`opencode-mcp: could not save session state: ${String(error)}\n`);
    }
}
/** Stable key for a directory; Windows paths are case-insensitive. */
export function keyFor(directory) {
    const resolved = path.resolve(directory);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}
export function rememberedSession(directory) {
    return load().sessions[keyFor(directory)]?.sessionId;
}
export function rememberSession(directory, sessionId) {
    const state = load();
    state.sessions[keyFor(directory)] = { sessionId, updatedAt: Date.now() };
    save(state);
}
export function forgetSession(directory) {
    const state = load();
    delete state.sessions[keyFor(directory)];
    save(state);
}
export function selectedProvider() {
    return load().selection?.providerID;
}
export function selectProvider(providerID) {
    const state = load();
    state.selection = { providerID };
    save(state);
}
export function selectedModel() {
    return load().selection?.model;
}
export function selectModel(model) {
    const state = load();
    state.selection = { ...state.selection, model };
    save(state);
}
export function currentProject() {
    return load().selection?.project;
}
export function selectCurrentProject(project) {
    const state = load();
    state.selection = { ...state.selection, project: { ...project, updatedAt: Date.now() } };
    save(state);
}
export function stateLocation() {
    return statePath;
}
