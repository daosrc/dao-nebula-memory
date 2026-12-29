export const SCHEMA_VERSION = 1;

export const KINDS = [
  'fact',
  'preference',
  'decision',
  'constraint',
  'pitfall',
  'procedure',
  'handoff',
  'episode',
  'note',
] as const;
export type Kind = (typeof KINDS)[number];

export const STATUSES = ['active', 'superseded', 'archived', 'pending_review'] as const;
export type Status = (typeof STATUSES)[number];

export const SENSITIVITIES = ['public', 'internal', 'private'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

export interface Source {
  type: string; // session | commit | url | human | agent | file | auto
  ref?: string;
}

export interface RedactionSummary {
  redacted: boolean;
  findings: Record<string, number>;
}

export interface MemoryRecord {
  id: string;
  schema: number;
  kind: Kind;
  scope: string; // project:<name> | global | user | org:<id>
  status: Status;
  title: string;
  body: string;
  tags: string[];
  created_at: string;
  updated_at: string;
  valid_from: string;
  valid_to: string | null;
  supersedes: string[];
  superseded_by: string | null;
  confidence: number; // 0..1
  importance: number; // 1..5
  pinned: boolean;
  source: Source;
  expires_at: string | null;
  sensitivity: Sensitivity;
  redaction: RedactionSummary;
}

export type ProposalType = 'merge' | 'supersede' | 'add' | 'archive';

export interface Proposal {
  id: string;
  schema: number;
  type: ProposalType;
  created_at: string;
  reason: string;
  origin: 'heuristic' | 'llm' | 'manual';
  /** 0..1；用于自动应用决策，启发式提案视为 1，旧提案缺省按保守值处理。 */
  confidence?: number;
  status: 'pending';
  payload: Record<string, unknown>;
}

export interface JournalEvent {
  ts: string;
  op: string;
  id?: string;
  actor?: string;
  data?: Record<string, unknown>;
}

export interface NewRecordInput {
  title?: string;
  body: string;
  kind?: Kind;
  scope?: string;
  tags?: string[];
  importance?: number;
  confidence?: number;
  pinned?: boolean;
  source?: Source;
  expires_at?: string | null;
  sensitivity?: Sensitivity;
  supersedes?: string[];
  status?: Status;
  /** 已经发生的去敏计数（用于对已脱敏文本二次入库时保留审计信息） */
  priorFindings?: Record<string, number>;
}

export const DEFAULT_SOURCE: Source = { type: 'human' };
