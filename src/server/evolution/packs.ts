import { z } from 'zod';
import type { CapabilityItem, CapabilityVersion } from '../../shared/types.js';
import type { WishDB } from '../db.js';
import { syncWorkspaceScripts } from './capabilities.js';

export const capabilityPackSchema = z.object({
  schemaVersion: z.literal('wishharness-pack/v1'),
  exportedAt: z.string().optional(),
  sourceProjectName: z.string().optional(),
  summary: z.string().default('Imported capability pack'),
  capabilities: z
    .array(
      z.object({
        key: z.string().min(2).max(64).regex(/^[a-z0-9._-]+$/i),
        name: z.string().min(2).max(120),
        type: z.enum(['rule', 'skill', 'script']),
        applicableWhen: z.string().max(300).default(''),
        content: z.string().min(5).max(8000),
        scriptCode: z.string().nullable().optional(),
        enabled: z.boolean().default(true),
      })
    )
    .min(1)
    .max(50),
});

export type CapabilityPack = z.infer<typeof capabilityPackSchema>;

export function exportProjectCapabilityPack(db: WishDB, projectId: string): CapabilityPack {
  const project = db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const activeVersion = project.activeCapabilityVersionId
    ? db.getCapabilityVersion(project.activeCapabilityVersionId)
    : null;
  const caps = activeVersion?.capabilities || [];

  return {
    schemaVersion: 'wishharness-pack/v1',
    exportedAt: new Date().toISOString(),
    sourceProjectName: project.name,
    summary: activeVersion?.summary || `Capabilities exported from ${project.name}`,
    capabilities: caps.map((c) => ({
      key: c.key,
      name: c.name,
      type: c.type,
      applicableWhen: c.applicableWhen,
      content: c.content,
      scriptCode: c.scriptCode ?? null,
      enabled: c.enabled,
    })),
  };
}

export function importCapabilityPackToProject(
  db: WishDB,
  projectId: string,
  rawPack: unknown,
  mode: 'merge' | 'replace' = 'merge'
): CapabilityVersion {
  const project = db.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);

  const pack = capabilityPackSchema.parse(rawPack);
  const baseVersionId = project.activeCapabilityVersionId;
  const baseCaps =
    mode === 'merge' && baseVersionId ? db.listCapabilitiesForVersion(baseVersionId) : [];

  const merged = new Map<string, Omit<CapabilityItem, 'id' | 'projectId' | 'versionId' | 'createdAt'>>();

  for (const c of baseCaps) {
    merged.set(c.key, {
      key: c.key,
      name: c.name,
      type: c.type,
      applicableWhen: c.applicableWhen,
      content: c.content,
      scriptCode: c.scriptCode ?? null,
      evidence: c.evidence,
      enabled: c.enabled,
      verified: c.verified,
    });
  }

  for (const incoming of pack.capabilities) {
    merged.set(incoming.key, {
      key: incoming.key,
      name: incoming.name,
      type: incoming.type,
      applicableWhen: incoming.applicableWhen,
      content: incoming.content,
      scriptCode: incoming.scriptCode ?? null,
      evidence: [],
      enabled: incoming.enabled,
      verified: false,
    });
  }

  const version = db.createCapabilityVersion(
    project.id,
    `Imported pack (${mode}): ${pack.summary}`,
    Array.from(merged.values()),
    baseVersionId,
    null
  );
  db.setProjectActiveVersion(project.id, version.id);
  syncWorkspaceScripts(project.rootPath, version.capabilities || []);
  return version;
}
