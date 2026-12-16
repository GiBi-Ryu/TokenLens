import type { AgentId, AgentSession, DetectionResult, NormalizedUsage, SourceLocation } from "@tokenlens/shared";
import type { DiscoveryContext } from "../platform/paths.ts";

export type { DiscoveryContext } from "../platform/paths.ts";
export type { DetectionResult, SourceLocation } from "@tokenlens/shared";

export interface ScanCursor {
  canonicalPath: string;
  mtimeMs: number;
  size: number;
  walMtimeMs?: number | undefined;
  walSize?: number | undefined;
  byteOffset?: number | undefined;
  remainder?: string | undefined;
}

export interface AdapterScanResult {
  usageRecords: NormalizedUsage[];
  sessions: AgentSession[];
  cursors: Record<string, ScanCursor>;
  warnings: string[];
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly name: string;
  readonly adapterKey: string;
  readonly capability: DetectionResult["capability"];
  detect(ctx: DiscoveryContext): Promise<DetectionResult>;
  discoverSources(ctx: DiscoveryContext): Promise<SourceLocation[]>;
  scan(ctx: DiscoveryContext, previousCursors?: Record<string, ScanCursor>): Promise<AdapterScanResult>;
  watch?(ctx: DiscoveryContext, onChange: (changedPaths: string[]) => void): Promise<() => Promise<void> | void>;
}
