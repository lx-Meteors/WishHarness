import fs from 'node:fs';
import path from 'node:path';
import type {
  CapabilityItem,
  CapabilityVersion,
  ProposalRecord,
  ProposedCapabilityChange,
} from '../../shared/types.js';
import type { WishDB } from '../db.js';

export function syncWorkspaceScripts(workspaceRoot: string, capabilities: CapabilityItem[]): string[] {
  const scriptsDir = path.join(workspaceRoot, '.wishharness', 'scripts');
  const activeScripts = capabilities.filter((c) => c.enabled && c.type === 'script' && c.scriptCode);

  if (activeScripts.length === 0) {
    if (fs.existsSync(scriptsDir)) {
      fs.rmSync(scriptsDir, { recursive: true, force: true });
    }
    return [];
  }

  fs.mkdirSync(scriptsDir, { recursive: true });
  const keepNames = new Set<string>();
  const materialized: string[] = [];

  for (const s of activeScripts) {
    const safeName = path.basename(s.key);
    keepNames.add(safeName);
    const fullPath = path.join(scriptsDir, safeName);
    fs.writeFileSync(fullPath, s.scriptCode!, { encoding: 'utf8', mode: 0o755 });
    materialized.push(path.join('.wishharness', 'scripts', safeName));
  }

  // Remove stale script files no longer in the active version
  for (const existing of fs.readdirSync(scriptsDir)) {
    if (!keepNames.has(existing)) {
      fs.rmSync(path.join(scriptsDir, existing), { force: true });
    }
  }

  return materialized;
}

export interface CapabilityDiffItem {
  key: string;
  action: 'add' | 'revise' | 'merge' | 'remove';
  name: string;
  type: CapabilityItem['type'];
  before: {
    name: string;
    applicableWhen: string;
    content: string;
    scriptCode?: string | null;
  } | null;
  after: {
    name: string;
    applicableWhen: string;
    content: string;
    scriptCode?: string | null;
  } | null;
  reason: string;
  evidence: ProposedCapabilityChange['evidence'];
}

export function computeCandidateCapabilities(
  baseCapabilities: CapabilityItem[],
  changes: ProposedCapabilityChange[],
  verified = false
): Omit<CapabilityItem, 'id' | 'projectId' | 'versionId' | 'createdAt'>[] {
  const map = new Map<string, Omit<CapabilityItem, 'id' | 'projectId' | 'versionId' | 'createdAt'>>();

  for (const cap of baseCapabilities) {
    map.set(cap.key, {
      key: cap.key,
      name: cap.name,
      type: cap.type,
      applicableWhen: cap.applicableWhen,
      content: cap.content,
      scriptCode: cap.scriptCode ?? null,
      evidence: cap.evidence,
      enabled: cap.enabled,
      verified: cap.verified,
    });
  }

  for (const ch of changes) {
    if (ch.action === 'remove') {
      map.delete(ch.key);
      for (const tk of ch.targetKeys || []) map.delete(tk);
      continue;
    }
    if (ch.action === 'merge') {
      for (const tk of ch.targetKeys || []) {
        if (tk !== ch.key) map.delete(tk);
      }
    }
    const existing = map.get(ch.key);
    map.set(ch.key, {
      key: ch.key,
      name: ch.name,
      type: ch.type,
      applicableWhen: ch.applicableWhen,
      content: ch.content,
      scriptCode: ch.scriptCode ?? existing?.scriptCode ?? null,
      evidence: ch.evidence.length > 0 ? ch.evidence : existing?.evidence || [],
      enabled: existing ? existing.enabled : true,
      verified: verified || Boolean(existing?.verified),
    });
  }

  return Array.from(map.values());
}

export function computeProposalDiff(
  baseCapabilities: CapabilityItem[],
  changes: ProposedCapabilityChange[]
): CapabilityDiffItem[] {
  const byKey = new Map(baseCapabilities.map((c) => [c.key, c]));

  return changes.map((ch) => {
    const prev = byKey.get(ch.key) || (ch.targetKeys?.[0] ? byKey.get(ch.targetKeys[0]) : undefined);
    return {
      key: ch.key,
      action: ch.action,
      name: ch.name,
      type: ch.type,
      before: prev
        ? {
            name: prev.name,
            applicableWhen: prev.applicableWhen,
            content: prev.content,
            scriptCode: prev.scriptCode ?? null,
          }
        : null,
      after:
        ch.action === 'remove'
          ? null
          : {
              name: ch.name,
              applicableWhen: ch.applicableWhen,
              content: ch.content,
              scriptCode: ch.scriptCode ?? null,
            },
      reason: ch.reason,
      evidence: ch.evidence,
    };
  });
}

export function applyProposalToProject(
  db: WishDB,
  proposal: ProposalRecord,
  options?: { verified?: boolean; allowUnverifiedScripts?: boolean }
): CapabilityVersion {
  if (proposal.status !== 'ready') {
    throw new Error(`Proposal ${proposal.id} cannot be applied in status "${proposal.status}".`);
  }
  const project = db.getProject(proposal.projectId);
  if (!project) throw new Error(`Project not found: ${proposal.projectId}`);

  // Trial-gate executable script capabilities unless verified or explicitly overridden
  const hasNewScript = proposal.changes.some(
    (c) => c.type === 'script' && c.action !== 'remove' && Boolean(c.scriptCode)
  );
  if (hasNewScript && !options?.verified && !options?.allowUnverifiedScripts) {
    throw new Error(
      'This proposal adds or modifies an executable script capability. Run a Sandboxed A/B Trial first (or pass allowUnverifiedScripts: true).'
    );
  }

  const baseVersionId = project.activeCapabilityVersionId;
  const baseCaps = baseVersionId ? db.listCapabilitiesForVersion(baseVersionId) : [];

  const nextItems = computeCandidateCapabilities(baseCaps, proposal.changes, Boolean(options?.verified));
  const summary =
    proposal.goal?.trim() ||
    proposal.problem?.trim() ||
    `Applied ${proposal.changes.length} capability change(s)`;

  const newVersion = db.createCapabilityVersion(
    project.id,
    summary,
    nextItems,
    baseVersionId,
    proposal.id
  );

  db.setProjectActiveVersion(project.id, newVersion.id);
  syncWorkspaceScripts(project.rootPath, newVersion.capabilities || []);
  db.updateProposal(proposal.id, { status: 'applied' });
  return newVersion;
}

export function rollbackProjectVersion(
  db: WishDB,
  projectId: string,
  targetVersionId: string | null
): { activeVersion: CapabilityVersion | null } {
  const project = db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);

  if (targetVersionId === null) {
    db.setProjectActiveVersion(projectId, null);
    syncWorkspaceScripts(project.rootPath, []);
    return { activeVersion: null };
  }

  const version = db.getCapabilityVersion(targetVersionId);
  if (!version || version.projectId !== projectId) {
    throw new Error(`Capability version ${targetVersionId} not found for project ${projectId}`);
  }

  db.setProjectActiveVersion(projectId, version.id);
  syncWorkspaceScripts(project.rootPath, version.capabilities || []);
  return { activeVersion: version };
}
