import type { AuditLogDocument } from '../entities/AuditLogDocument.js';

export interface AuditLogRepositoryPort {
  existsByEventId(eventId: string): Promise<boolean>;
  saveAuditLog(doc: AuditLogDocument): Promise<'inserted' | 'duplicate'>;
  incrementTenantCostRollup(
    tenantId: string,
    providerId: string,
    costUsd: number,
    latencyMs: number,
    bucketDate: string
  ): Promise<void>;
}
