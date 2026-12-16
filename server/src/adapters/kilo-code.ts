import { makeVscodeTaskAdapter, VSCODE_TASK_CONFIGS } from "./vscode-tasks.ts";
export const kiloCodeAdapter = makeVscodeTaskAdapter(VSCODE_TASK_CONFIGS["kilo-code"]!);
export function createKiloCodeAdapter() { return kiloCodeAdapter; }
