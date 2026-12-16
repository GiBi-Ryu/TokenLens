import { makeVscodeTaskAdapter, VSCODE_TASK_CONFIGS } from "./vscode-tasks.ts";
export const clineAdapter = makeVscodeTaskAdapter(VSCODE_TASK_CONFIGS.cline!);
export function createClineAdapter() { return clineAdapter; }
export { parseVscodeTaskDir, vscodeTaskRoots } from "./vscode-tasks.ts";
