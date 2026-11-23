import type { Collection, Db } from 'mongodb';
import type { AuditLogDocument } from '../../domain/entities/AuditLogDocument.js';
import type { AuditLogRepositoryPort } from '../../domain/ports/AuditLogRepositoryPort.js';

interface CostRollupDoc {
  tenantId: string;
  providerId: string;
  bucketDate: string;
  requestCount: number;
  totalCostUsd: number;
  totalLatencyMs: number;
  updatedAt: Date;
}

export class MongoAuditLogRepository implements AuditLogRepositoryPort {
  private readonly auditCollection: Collection<AuditLogDocument>;
  private readonly rollupCollection: Collection<CostRollupDoc>;

  constructor(db: Db) {
    this.auditCollection = db.collection<AuditLogDocument>('telemetry_events');
    this.rollupCollection = db.collection<CostRollupDoc>('tenant_cost_rollups');
  }

  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.auditCollection.createIndex({ eventId: 1 }, { unique: true }),
      this.auditCollection.createIndex({ tenantId: 1, processedAt: -1 }),
      this.auditCollection.createIndex({ correlationId: 1 }),
      this.auditCollection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      this.rollupCollection.createIndex(
        { tenantId: 1, providerId: 1, bucketDate: 1 },
        { unique: true }
      ),
    ]);
  }

  async existsByEventId(eventId: string): Promise<boolean> {
    const doc = await this.auditCollection.findOne({ eventId }, { projection: { _id: 1 } });
    return doc !== null;
  }

  async saveAuditLog(doc: AuditLogDocument): Promise<'inserted' | 'duplicate'> {
    try {
      await this.auditCollection.insertOne(doc);
      return 'inserted';
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async incrementTenantCostRollup(
    tenantId: string,
    providerId: string,
    costUsd: number,
    latencyMs: number,
    bucketDate: string
  ): Promise<void> {
    await this.rollupCollection.updateOne(
      { tenantId, providerId, bucketDate },
      {
        $inc: {
          requestCount: 1,
          totalCostUsd: costUsd,
          totalLatencyMs: latencyMs,
        },
        $set: {
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}
