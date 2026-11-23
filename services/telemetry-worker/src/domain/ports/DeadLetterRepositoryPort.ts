import type { DeadLetterDocument } from '../entities/DeadLetterDocument.js';

export interface DeadLetterRepositoryPort {
  saveDeadLetter(doc: DeadLetterDocument): Promise<void>;
}
