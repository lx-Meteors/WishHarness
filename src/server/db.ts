import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { getDataDir, getDefaultSettings } from './config.js';
import type {
  AppSettings,
  CapabilityItem,
  CapabilityVersion,
  Conversation,
  PendingConfirmation,
  Project,
  ProposalRecord,
  RunEventRecord,
  RunRecord,
  RunStatus,
  TrialRunRecord,
  UIMessage,
} from '../shared/types.js';

export interface WorkingContextRecord {
  conversationId: string;
  messages: unknown[];
  compactionCount: number;
  lastCompactedAt: string | null;
  updatedAt: string;
}

export interface WriteOpRecord {
  id: string;
  runId: string;
  conversationId: string;
  commandHash: string;
  command: string;
  status: 'pending' | 'completed' | 'ambiguous' | 'confirmed' | 'skipped';
  outputSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export function stableProjectId(rootPath: string): string {
  const normalized = path.resolve(rootPath);
  const hash = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return `proj_${hash}`;
}

export class WishDB {
  public db: DatabaseSync;
  public dbPath: string;

  constructor(dbPath?: string) {
    const dir = getDataDir();
    this.dbPath = dbPath || path.join(dir, 'wishharness.db');
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        active_capability_version_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        run_id TEXT,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS working_contexts (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        messages_json TEXT NOT NULL DEFAULT '[]',
        compaction_count INTEGER NOT NULL DEFAULT 0,
        last_compacted_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        capability_version_id TEXT,
        loaded_capability_ids_json TEXT NOT NULL DEFAULT '[]',
        stop_reason TEXT,
        error_message TEXT,
        pending_action_json TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        context_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        turn_count INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS run_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_run_events_run_seq ON run_events(run_id, seq);
      CREATE INDEX IF NOT EXISTS idx_run_events_conv_seq ON run_events(conversation_id, seq);

      CREATE TABLE IF NOT EXISTS write_ops (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        command_hash TEXT NOT NULL,
        command TEXT NOT NULL,
        status TEXT NOT NULL,
        output_summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS capability_versions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version_num INTEGER NOT NULL,
        parent_version_id TEXT,
        source_proposal_id TEXT,
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS capabilities (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        version_id TEXT NOT NULL REFERENCES capability_versions(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        applicable_when TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        script_code TEXT,
        evidence_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        verified INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS proposals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        base_version_id TEXT,
        status TEXT NOT NULL,
        goal TEXT,
        selected_conversation_ids_json TEXT NOT NULL DEFAULT '[]',
        excluded_conversation_ids_json TEXT NOT NULL DEFAULT '[]',
        read_scope_summary TEXT NOT NULL DEFAULT '',
        proposer_engine TEXT NOT NULL DEFAULT '',
        proposer_log TEXT NOT NULL DEFAULT '',
        problem TEXT NOT NULL DEFAULT '',
        rationale TEXT NOT NULL DEFAULT '',
        changes_json TEXT NOT NULL DEFAULT '[]',
        stage_dir TEXT,
        error_message TEXT,
        budget_json TEXT NOT NULL DEFAULT '{}',
        usage_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS trial_runs (
        id TEXT PRIMARY KEY,
        proposal_id TEXT NOT NULL REFERENCES proposals(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        case_source TEXT NOT NULL,
        is_single_case INTEGER NOT NULL DEFAULT 0,
        input_prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        baseline_version_id TEXT,
        baseline_result_json TEXT,
        candidate_result_json TEXT,
        comparison_json TEXT,
        created_at TEXT NOT NULL,
        finished_at TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  // ---- Projects ----
  openOrCreateProject(rootPath: string, customName?: string): Project {
    const resolved = path.resolve(rootPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Directory does not exist: ${resolved}`);
    }
    const existing = this.db
      .prepare('SELECT * FROM projects WHERE root_path = ?')
      .get(resolved) as Record<string, unknown> | undefined;

    if (existing) {
      const now = nowIso();
      this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, existing.id as string);
      return this.mapProject({ ...existing, updated_at: now });
    }

    const id = stableProjectId(resolved);
    const name = (customName && customName.trim()) || path.basename(resolved);
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, active_capability_version_id, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?)`
      )
      .run(id, name, resolved, now, now);

    return {
      id,
      name,
      rootPath: resolved,
      activeCapabilityVersionId: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  listProjects(): Project[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapProject(r));
  }

  getProject(id: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  setProjectActiveVersion(projectId: string, versionId: string | null): void {
    this.db
      .prepare('UPDATE projects SET active_capability_version_id = ?, updated_at = ? WHERE id = ?')
      .run(versionId, nowIso(), projectId);
  }

  private mapProject(row: Record<string, unknown>): Project {
    return {
      id: String(row.id),
      name: String(row.name),
      rootPath: String(row.root_path),
      activeCapabilityVersionId: row.active_capability_version_id ? String(row.active_capability_version_id) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  // ---- Conversations ----
  createConversation(projectId: string, title?: string): Conversation {
    const id = makeId('conv');
    const now = nowIso();
    const convTitle = (title && title.trim()) || '新对话';
    this.db
      .prepare(
        `INSERT INTO conversations (id, project_id, title, archived, created_at, updated_at)
         VALUES (?, ?, ?, 0, ?, ?)`
      )
      .run(id, projectId, convTitle, now, now);

    this.db
      .prepare(
        `INSERT INTO working_contexts (conversation_id, messages_json, compaction_count, last_compacted_at, updated_at)
         VALUES (?, '[]', 0, NULL, ?)`
      )
      .run(id, now);

    return {
      id,
      projectId,
      title: convTitle,
      archived: false,
      createdAt: now,
      updatedAt: now,
      lastRunStatus: null,
      messageCount: 0,
    };
  }

  listConversations(projectId: string, includeArchived = true): Conversation[] {
    const sql = includeArchived
      ? `SELECT c.*,
          (SELECT status FROM runs r WHERE r.conversation_id = c.id ORDER BY r.started_at DESC LIMIT 1) AS last_run_status,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c WHERE c.project_id = ? ORDER BY c.updated_at DESC`
      : `SELECT c.*,
          (SELECT status FROM runs r WHERE r.conversation_id = c.id ORDER BY r.started_at DESC LIMIT 1) AS last_run_status,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c WHERE c.project_id = ? AND c.archived = 0 ORDER BY c.updated_at DESC`;
    const rows = this.db.prepare(sql).all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      archived: Boolean(r.archived),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      lastRunStatus: (r.last_run_status as RunStatus | null) || null,
      messageCount: Number(r.message_count || 0),
    }));
  }

  getConversation(id: string): Conversation | null {
    const r = this.db
      .prepare(
        `SELECT c.*,
          (SELECT status FROM runs r WHERE r.conversation_id = c.id ORDER BY r.started_at DESC LIMIT 1) AS last_run_status,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
         FROM conversations c WHERE c.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      archived: Boolean(r.archived),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      lastRunStatus: (r.last_run_status as RunStatus | null) || null,
      messageCount: Number(r.message_count || 0),
    };
  }

  updateConversation(id: string, patch: { title?: string; archived?: boolean }): Conversation | null {
    const existing = this.getConversation(id);
    if (!existing) return null;
    const title = patch.title !== undefined ? patch.title.trim() || existing.title : existing.title;
    const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0;
    const now = nowIso();
    this.db
      .prepare('UPDATE conversations SET title = ?, archived = ?, updated_at = ? WHERE id = ?')
      .run(title, archived, now, id);
    return this.getConversation(id);
  }

  touchConversation(id: string): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso(), id);
  }

  // ---- Messages (Immutable UI Conversation History) ----
  addMessage(
    conversationId: string,
    role: UIMessage['role'],
    content: string,
    runId: string | null = null,
    meta: Record<string, unknown> = {}
  ): UIMessage {
    const id = makeId('msg');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO messages (id, conversation_id, run_id, role, content, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, conversationId, runId, role, content, JSON.stringify(meta), now);
    this.touchConversation(conversationId);
    return { id, conversationId, runId, role, content, meta, createdAt: now };
  }

  listMessages(conversationId: string): UIMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(conversationId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      conversationId: String(r.conversation_id),
      runId: r.run_id ? String(r.run_id) : null,
      role: String(r.role) as UIMessage['role'],
      content: String(r.content),
      meta: JSON.parse(String(r.meta_json || '{}')) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  // ---- Working Context (Model-side context, independent from UI history) ----
  getWorkingContext(conversationId: string): WorkingContextRecord {
    const row = this.db
      .prepare('SELECT * FROM working_contexts WHERE conversation_id = ?')
      .get(conversationId) as Record<string, unknown> | undefined;
    if (!row) {
      const now = nowIso();
      this.db
        .prepare(
          `INSERT INTO working_contexts (conversation_id, messages_json, compaction_count, last_compacted_at, updated_at)
           VALUES (?, '[]', 0, NULL, ?)`
        )
        .run(conversationId, now);
      return {
        conversationId,
        messages: [],
        compactionCount: 0,
        lastCompactedAt: null,
        updatedAt: now,
      };
    }
    return {
      conversationId: String(row.conversation_id),
      messages: JSON.parse(String(row.messages_json || '[]')) as unknown[],
      compactionCount: Number(row.compaction_count || 0),
      lastCompactedAt: row.last_compacted_at ? String(row.last_compacted_at) : null,
      updatedAt: String(row.updated_at),
    };
  }

  saveWorkingContext(
    conversationId: string,
    messages: unknown[],
    compacted = false
  ): WorkingContextRecord {
    const existing = this.getWorkingContext(conversationId);
    const now = nowIso();
    const compactionCount = compacted ? existing.compactionCount + 1 : existing.compactionCount;
    const lastCompactedAt = compacted ? now : existing.lastCompactedAt;
    this.db
      .prepare(
        `UPDATE working_contexts
         SET messages_json = ?, compaction_count = ?, last_compacted_at = ?, updated_at = ?
         WHERE conversation_id = ?`
      )
      .run(JSON.stringify(messages), compactionCount, lastCompactedAt, now, conversationId);
    return {
      conversationId,
      messages,
      compactionCount,
      lastCompactedAt,
      updatedAt: now,
    };
  }

  // ---- Runs & Events ----
  createRun(
    projectId: string,
    conversationId: string,
    capabilityVersionId: string | null,
    loadedCapabilityIds: string[] = []
  ): RunRecord {
    const id = makeId('run');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO runs (
          id, project_id, conversation_id, status, capability_version_id,
          loaded_capability_ids_json, started_at, updated_at
        ) VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`
      )
      .run(id, projectId, conversationId, capabilityVersionId, JSON.stringify(loadedCapabilityIds), now, now);
    return this.getRun(id)!;
  }

  getRun(id: string): RunRecord | null {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.mapRun(r) : null;
  }

  listRuns(conversationId: string): RunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM runs WHERE conversation_id = ? ORDER BY started_at DESC')
      .all(conversationId) as Record<string, unknown>[];
    return rows.map((r) => this.mapRun(r));
  }

  listIncompleteRuns(): RunRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM runs WHERE status IN ('running', 'queued') ORDER BY started_at ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapRun(r));
  }

  updateRun(
    id: string,
    patch: Partial<{
      status: RunStatus;
      loadedCapabilityIds: string[];
      stopReason: string | null;
      errorMessage: string | null;
      pendingAction: PendingConfirmation | null;
      inputTokens: number;
      outputTokens: number;
      contextTokens: number;
      costUsd: number;
      turnCount: number;
      finishedAt: string | null;
    }>
  ): RunRecord | null {
    const cur = this.getRun(id);
    if (!cur) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE runs SET
          status = ?,
          loaded_capability_ids_json = ?,
          stop_reason = ?,
          error_message = ?,
          pending_action_json = ?,
          input_tokens = ?,
          output_tokens = ?,
          context_tokens = ?,
          cost_usd = ?,
          turn_count = ?,
          finished_at = ?,
          updated_at = ?
        WHERE id = ?`
      )
      .run(
        patch.status ?? cur.status,
        JSON.stringify(patch.loadedCapabilityIds ?? cur.loadedCapabilityIds),
        patch.stopReason !== undefined ? patch.stopReason : cur.stopReason,
        patch.errorMessage !== undefined ? patch.errorMessage : cur.errorMessage,
        patch.pendingAction !== undefined
          ? patch.pendingAction
            ? JSON.stringify(patch.pendingAction)
            : null
          : cur.pendingAction
            ? JSON.stringify(cur.pendingAction)
            : null,
        patch.inputTokens ?? cur.inputTokens,
        patch.outputTokens ?? cur.outputTokens,
        patch.contextTokens ?? cur.contextTokens,
        patch.costUsd ?? cur.costUsd,
        patch.turnCount ?? cur.turnCount,
        patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
        now,
        id
      );
    return this.getRun(id);
  }

  private mapRun(r: Record<string, unknown>): RunRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      conversationId: String(r.conversation_id),
      status: String(r.status) as RunStatus,
      capabilityVersionId: r.capability_version_id ? String(r.capability_version_id) : null,
      loadedCapabilityIds: JSON.parse(String(r.loaded_capability_ids_json || '[]')) as string[],
      stopReason: r.stop_reason ? String(r.stop_reason) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      pendingAction: r.pending_action_json ? (JSON.parse(String(r.pending_action_json)) as PendingConfirmation) : null,
      inputTokens: Number(r.input_tokens || 0),
      outputTokens: Number(r.output_tokens || 0),
      contextTokens: Number(r.context_tokens || 0),
      costUsd: Number(r.cost_usd || 0),
      turnCount: Number(r.turn_count || 0),
      startedAt: String(r.started_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
      updatedAt: String(r.updated_at),
    };
  }

  appendRunEvent(
    runId: string,
    conversationId: string,
    type: RunEventRecord['type'],
    payload: Record<string, unknown>
  ): RunEventRecord {
    const id = makeId('evt');
    const now = nowIso();
    const res = this.db
      .prepare(
        `INSERT INTO run_events (id, run_id, conversation_id, type, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, runId, conversationId, type, JSON.stringify(payload), now);
    return {
      seq: Number(res.lastInsertRowid),
      id,
      runId,
      conversationId,
      type,
      payload,
      createdAt: now,
    };
  }

  listRunEvents(runId: string, afterSeq = 0): RunEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC')
      .all(runId, afterSeq) as Record<string, unknown>[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: String(r.id),
      runId: String(r.run_id),
      conversationId: String(r.conversation_id),
      type: String(r.type) as RunEventRecord['type'],
      payload: JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  listConversationEvents(conversationId: string, afterSeq = 0): RunEventRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM run_events WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC')
      .all(conversationId, afterSeq) as Record<string, unknown>[];
    return rows.map((r) => ({
      seq: Number(r.seq),
      id: String(r.id),
      runId: String(r.run_id),
      conversationId: String(r.conversation_id),
      type: String(r.type) as RunEventRecord['type'],
      payload: JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>,
      createdAt: String(r.created_at),
    }));
  }

  // ---- Write-Op Idempotency & Crash Recovery ----
  recordWriteOp(runId: string, conversationId: string, commandHash: string, command: string): WriteOpRecord {
    const id = makeId('wop');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO write_ops (id, run_id, conversation_id, command_hash, command, status, output_summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`
      )
      .run(id, runId, conversationId, commandHash, command, now, now);
    return {
      id,
      runId,
      conversationId,
      commandHash,
      command,
      status: 'pending',
      outputSummary: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  updateWriteOp(
    id: string,
    status: WriteOpRecord['status'],
    outputSummary?: string
  ): WriteOpRecord | null {
    const now = nowIso();
    this.db
      .prepare('UPDATE write_ops SET status = ?, output_summary = COALESCE(?, output_summary), updated_at = ? WHERE id = ?')
      .run(status, outputSummary ?? null, now, id);
    const r = this.db.prepare('SELECT * FROM write_ops WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.mapWriteOp(r) : null;
  }

  findCompletedWriteOp(runId: string, commandHash: string): WriteOpRecord | null {
    const r = this.db
      .prepare(`SELECT * FROM write_ops WHERE run_id = ? AND command_hash = ? AND status IN ('completed', 'confirmed') LIMIT 1`)
      .get(runId, commandHash) as Record<string, unknown> | undefined;
    return r ? this.mapWriteOp(r) : null;
  }

  listPendingWriteOps(runId: string): WriteOpRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM write_ops WHERE run_id = ? AND status IN ('pending', 'ambiguous') ORDER BY created_at ASC`)
      .all(runId) as Record<string, unknown>[];
    return rows.map((r) => this.mapWriteOp(r));
  }

  private mapWriteOp(r: Record<string, unknown>): WriteOpRecord {
    return {
      id: String(r.id),
      runId: String(r.run_id),
      conversationId: String(r.conversation_id),
      commandHash: String(r.command_hash),
      command: String(r.command),
      status: String(r.status) as WriteOpRecord['status'],
      outputSummary: r.output_summary ? String(r.output_summary) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // ---- Capabilities & Versions ----
  createCapabilityVersion(
    projectId: string,
    summary: string,
    items: Omit<CapabilityItem, 'id' | 'projectId' | 'versionId' | 'createdAt'>[],
    parentVersionId: string | null = null,
    sourceProposalId: string | null = null
  ): CapabilityVersion {
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(version_num), 0) AS max_num FROM capability_versions WHERE project_id = ?')
      .get(projectId) as Record<string, unknown>;
    const versionNum = Number(maxRow.max_num || 0) + 1;
    const versionId = makeId('capv');
    const now = nowIso();

    this.db
      .prepare(
        `INSERT INTO capability_versions (id, project_id, version_num, parent_version_id, source_proposal_id, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(versionId, projectId, versionNum, parentVersionId, sourceProposalId, summary, now);

    const capabilities: CapabilityItem[] = [];
    const stmt = this.db.prepare(
      `INSERT INTO capabilities (id, project_id, version_id, key, name, type, applicable_when, content, script_code, evidence_json, enabled, verified, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const item of items) {
      const capId = makeId('cap');
      stmt.run(
        capId,
        projectId,
        versionId,
        item.key,
        item.name,
        item.type,
        item.applicableWhen,
        item.content,
        item.scriptCode ?? null,
        JSON.stringify(item.evidence || []),
        item.enabled ? 1 : 0,
        item.verified ? 1 : 0,
        now
      );
      capabilities.push({
        ...item,
        id: capId,
        projectId,
        versionId,
        createdAt: now,
      });
    }

    return {
      id: versionId,
      projectId,
      versionNum,
      parentVersionId,
      sourceProposalId,
      summary,
      createdAt: now,
      capabilities,
    };
  }

  getCapabilityVersion(versionId: string): CapabilityVersion | null {
    const r = this.db
      .prepare('SELECT * FROM capability_versions WHERE id = ?')
      .get(versionId) as Record<string, unknown> | undefined;
    if (!r) return null;
    const capabilities = this.listCapabilitiesForVersion(versionId);
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      versionNum: Number(r.version_num),
      parentVersionId: r.parent_version_id ? String(r.parent_version_id) : null,
      sourceProposalId: r.source_proposal_id ? String(r.source_proposal_id) : null,
      summary: String(r.summary || ''),
      createdAt: String(r.created_at),
      capabilities,
    };
  }

  listCapabilityVersions(projectId: string): CapabilityVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM capability_versions WHERE project_id = ? ORDER BY version_num DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      versionNum: Number(r.version_num),
      parentVersionId: r.parent_version_id ? String(r.parent_version_id) : null,
      sourceProposalId: r.source_proposal_id ? String(r.source_proposal_id) : null,
      summary: String(r.summary || ''),
      createdAt: String(r.created_at),
      capabilities: this.listCapabilitiesForVersion(String(r.id)),
    }));
  }

  listCapabilitiesForVersion(versionId: string): CapabilityItem[] {
    const rows = this.db
      .prepare('SELECT * FROM capabilities WHERE version_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(versionId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      projectId: String(r.project_id),
      versionId: String(r.version_id),
      key: String(r.key),
      name: String(r.name),
      type: String(r.type) as CapabilityItem['type'],
      applicableWhen: String(r.applicable_when || ''),
      content: String(r.content),
      scriptCode: r.script_code ? String(r.script_code) : null,
      evidence: JSON.parse(String(r.evidence_json || '[]')) as CapabilityItem['evidence'],
      enabled: Boolean(r.enabled),
      verified: Boolean(r.verified),
      createdAt: String(r.created_at),
    }));
  }

  toggleCapabilityEnabled(capabilityId: string, enabled: boolean): CapabilityItem | null {
    this.db.prepare('UPDATE capabilities SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, capabilityId);
    const r = this.db.prepare('SELECT * FROM capabilities WHERE id = ?').get(capabilityId) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      versionId: String(r.version_id),
      key: String(r.key),
      name: String(r.name),
      type: String(r.type) as CapabilityItem['type'],
      applicableWhen: String(r.applicable_when || ''),
      content: String(r.content),
      scriptCode: r.script_code ? String(r.script_code) : null,
      evidence: JSON.parse(String(r.evidence_json || '[]')) as CapabilityItem['evidence'],
      enabled: Boolean(r.enabled),
      verified: Boolean(r.verified),
      createdAt: String(r.created_at),
    };
  }

  // ---- Proposals & Trials ----
  createProposal(input: {
    projectId: string;
    baseVersionId: string | null;
    status: ProposalRecord['status'];
    goal: string | null;
    selectedConversationIds: string[];
    excludedConversationIds: string[];
    readScopeSummary: string;
    proposerEngine: string;
    stageDir: string | null;
    budget: ProposalRecord['budget'];
  }): ProposalRecord {
    const id = makeId('prop');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO proposals (
          id, project_id, base_version_id, status, goal,
          selected_conversation_ids_json, excluded_conversation_ids_json,
          read_scope_summary, proposer_engine, proposer_log,
          problem, rationale, changes_json, stage_dir, error_message,
          budget_json, usage_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '[]', ?, NULL, ?, '{}', ?, ?)`
      )
      .run(
        id,
        input.projectId,
        input.baseVersionId,
        input.status,
        input.goal,
        JSON.stringify(input.selectedConversationIds),
        JSON.stringify(input.excludedConversationIds),
        input.readScopeSummary,
        input.proposerEngine,
        input.stageDir,
        JSON.stringify(input.budget),
        now,
        now
      );
    return this.getProposal(id)!;
  }

  updateProposal(
    id: string,
    patch: Partial<{
      status: ProposalRecord['status'];
      proposerEngine: string;
      proposerLog: string;
      problem: string;
      rationale: string;
      changes: ProposalRecord['changes'];
      stageDir: string | null;
      errorMessage: string | null;
      usage: ProposalRecord['usage'];
    }>
  ): ProposalRecord | null {
    const cur = this.getProposal(id);
    if (!cur) return null;
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE proposals SET
          status = ?,
          proposer_engine = ?,
          proposer_log = ?,
          problem = ?,
          rationale = ?,
          changes_json = ?,
          stage_dir = ?,
          error_message = ?,
          usage_json = ?,
          updated_at = ?
        WHERE id = ?`
      )
      .run(
        patch.status ?? cur.status,
        patch.proposerEngine ?? cur.proposerEngine,
        patch.proposerLog !== undefined ? patch.proposerLog : cur.proposerLog,
        patch.problem !== undefined ? patch.problem : cur.problem,
        patch.rationale !== undefined ? patch.rationale : cur.rationale,
        JSON.stringify(patch.changes ?? cur.changes),
        patch.stageDir !== undefined ? patch.stageDir : cur.stageDir,
        patch.errorMessage !== undefined ? patch.errorMessage : cur.errorMessage,
        JSON.stringify(patch.usage ?? cur.usage),
        now,
        id
      );
    return this.getProposal(id);
  }

  listProposals(projectId: string): ProposalRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM proposals WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Record<string, unknown>[];
    return rows.map((r) => this.mapProposal(r));
  }

  getProposal(id: string): ProposalRecord | null {
    const r = this.db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? this.mapProposal(r) : null;
  }

  private mapProposal(r: Record<string, unknown>): ProposalRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      baseVersionId: r.base_version_id ? String(r.base_version_id) : null,
      status: String(r.status) as ProposalRecord['status'],
      goal: r.goal ? String(r.goal) : null,
      selectedConversationIds: JSON.parse(String(r.selected_conversation_ids_json || '[]')) as string[],
      excludedConversationIds: JSON.parse(String(r.excluded_conversation_ids_json || '[]')) as string[],
      readScopeSummary: String(r.read_scope_summary || ''),
      proposerEngine: String(r.proposer_engine || ''),
      proposerLog: String(r.proposer_log || ''),
      problem: String(r.problem || ''),
      rationale: String(r.rationale || ''),
      changes: JSON.parse(String(r.changes_json || '[]')) as ProposalRecord['changes'],
      stageDir: r.stage_dir ? String(r.stage_dir) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      budget: JSON.parse(String(r.budget_json || '{}')) as ProposalRecord['budget'],
      usage: JSON.parse(String(r.usage_json || '{}')) as ProposalRecord['usage'],
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  createTrialRun(input: {
    proposalId: string;
    projectId: string;
    caseSource: TrialRunRecord['caseSource'];
    isSingleCase: boolean;
    inputPrompt: string;
    baselineVersionId: string | null;
  }): TrialRunRecord {
    const id = makeId('trial');
    const now = nowIso();
    this.db
      .prepare(
        `INSERT INTO trial_runs (
          id, proposal_id, project_id, case_source, is_single_case,
          input_prompt, status, baseline_version_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)`
      )
      .run(
        id,
        input.proposalId,
        input.projectId,
        input.caseSource,
        input.isSingleCase ? 1 : 0,
        input.inputPrompt,
        input.baselineVersionId,
        now
      );
    return this.getTrialRun(id)!;
  }

  updateTrialRun(
    id: string,
    patch: Partial<{
      status: TrialRunRecord['status'];
      baselineResult: TrialRunRecord['baselineResult'];
      candidateResult: TrialRunRecord['candidateResult'];
      comparison: TrialRunRecord['comparison'];
      finishedAt: string | null;
    }>
  ): TrialRunRecord | null {
    const cur = this.getTrialRun(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE trial_runs SET
          status = ?,
          baseline_result_json = ?,
          candidate_result_json = ?,
          comparison_json = ?,
          finished_at = ?
        WHERE id = ?`
      )
      .run(
        patch.status ?? cur.status,
        patch.baselineResult !== undefined
          ? patch.baselineResult
            ? JSON.stringify(patch.baselineResult)
            : null
          : cur.baselineResult
            ? JSON.stringify(cur.baselineResult)
            : null,
        patch.candidateResult !== undefined
          ? patch.candidateResult
            ? JSON.stringify(patch.candidateResult)
            : null
          : cur.candidateResult
            ? JSON.stringify(cur.candidateResult)
            : null,
        patch.comparison !== undefined
          ? patch.comparison
            ? JSON.stringify(patch.comparison)
            : null
          : cur.comparison
            ? JSON.stringify(cur.comparison)
            : null,
        patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
        id
      );
    return this.getTrialRun(id);
  }

  getTrialRun(id: string): TrialRunRecord | null {
    const r = this.db.prepare('SELECT * FROM trial_runs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      proposalId: String(r.proposal_id),
      projectId: String(r.project_id),
      caseSource: String(r.case_source) as TrialRunRecord['caseSource'],
      isSingleCase: Boolean(r.is_single_case),
      inputPrompt: String(r.input_prompt),
      status: String(r.status) as TrialRunRecord['status'],
      baselineVersionId: r.baseline_version_id ? String(r.baseline_version_id) : null,
      baselineResult: r.baseline_result_json ? JSON.parse(String(r.baseline_result_json)) : null,
      candidateResult: r.candidate_result_json ? JSON.parse(String(r.candidate_result_json)) : null,
      comparison: r.comparison_json ? JSON.parse(String(r.comparison_json)) : null,
      createdAt: String(r.created_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
    };
  }

  listTrialRuns(proposalId: string): TrialRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM trial_runs WHERE proposal_id = ? ORDER BY created_at DESC')
      .all(proposalId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      proposalId: String(r.proposal_id),
      projectId: String(r.project_id),
      caseSource: String(r.case_source) as TrialRunRecord['caseSource'],
      isSingleCase: Boolean(r.is_single_case),
      inputPrompt: String(r.input_prompt),
      status: String(r.status) as TrialRunRecord['status'],
      baselineVersionId: r.baseline_version_id ? String(r.baseline_version_id) : null,
      baselineResult: r.baseline_result_json ? JSON.parse(String(r.baseline_result_json)) : null,
      candidateResult: r.candidate_result_json ? JSON.parse(String(r.candidate_result_json)) : null,
      comparison: r.comparison_json ? JSON.parse(String(r.comparison_json)) : null,
      createdAt: String(r.created_at),
      finishedAt: r.finished_at ? String(r.finished_at) : null,
    }));
  }

  // ---- Settings ----
  getSettings(): AppSettings {
    const defaults = getDefaultSettings();
    const row = this.db.prepare(`SELECT value_json FROM settings WHERE key = 'app_settings'`).get() as
      | Record<string, unknown>
      | undefined;
    if (!row) return defaults;
    try {
      const saved = JSON.parse(String(row.value_json)) as Partial<AppSettings>;
      return {
        inner: { ...defaults.inner, ...(saved.inner || {}) },
        proposer: { ...defaults.proposer, ...(saved.proposer || {}) },
        theme: saved.theme || defaults.theme,
      };
    } catch {
      return defaults;
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    const current = this.getSettings();
    const merged: AppSettings = {
      inner: {
        ...current.inner,
        ...(patch.inner || {}),
        apiKey:
          patch.inner?.apiKey && !patch.inner.apiKey.startsWith('••••')
            ? patch.inner.apiKey
            : patch.inner?.apiKey === ''
              ? ''
              : current.inner.apiKey,
      },
      proposer: {
        ...current.proposer,
        ...(patch.proposer || {}),
        apiKey:
          patch.proposer?.apiKey && !patch.proposer.apiKey.startsWith('••••')
            ? patch.proposer.apiKey
            : patch.proposer?.apiKey === ''
              ? ''
              : current.proposer.apiKey,
      },
      theme: patch.theme ?? current.theme,
    };
    this.db
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(JSON.stringify(merged), nowIso());
    return merged;
  }
}
