import type { Collection, Db } from 'mongodb';
import type { DeadLetterDocument } from '../../domain/entities/DeadLetterDocument.js';
import type { DeadLetterRepositoryPort } from '../../domain/ports/DeadLetterRepositoryPort.js';

export class MongoDeadLetterRepository implements DeadLetterRepositoryPort {
  private readonly collection: Collection<DeadLetterDocument>;

  constructor(db: Db) {
    this.collection = db.collection<DeadLetterDocument>('dead_letter_events');
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex({ eventId: 1, failedAt: -1 });
  }

  async saveDeadLetter(doc: DeadLetterDocument): Promise<void> {
    await this.collection.insertOne(doc);
  }
}
