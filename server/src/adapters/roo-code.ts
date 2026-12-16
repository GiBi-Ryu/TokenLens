import { makeVscodeTaskAdapter, VSCODE_TASK_CONFIGS } from "./vscode-tasks.ts";
export const rooCodeAdapter = makeVscodeTaskAdapter(VSCODE_TASK_CONFIGS["roo-code"]!);
export function createRooCodeAdapter() { return rooCodeAdapter; }
