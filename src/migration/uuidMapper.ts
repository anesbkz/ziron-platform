/**
 * ZIRON / VIREXON BIOSCIENCES — SUPABASE MIGRATION
 * PHASE 6B: STEP 1 — DETERMINISTIC UUID MAPPER
 *
 * Implements deterministic RFC 4122 UUIDv5 identifier mapping:
 * - Maps Firebase Auth UIDs to deterministic Supabase UUIDs.
 * - Maps Firestore document string IDs to deterministic UUIDs for tables requiring UUID PKs.
 * - Maintains an isolated, bidirectional registry to preserve original Firebase identifiers.
 * - Never assumes Firebase UID == Supabase UUID.
 * - Never uses email as identity key.
 */

import crypto from 'crypto';

/**
 * ZIRON canonical namespace UUID (RFC 4122 standard).
 * All deterministic UUIDv5 values generated for this migration are scoped to this namespace.
 */
export const ZIRON_MIGRATION_NAMESPACE = 'e4b3c000-7212-4a00-8000-000000000001';

/**
 * Generates an RFC 4122 compliant UUIDv5 (SHA-1 hash of namespace + name).
 */
export function generateUuidV5(name: string, namespaceUuid: string = ZIRON_MIGRATION_NAMESPACE): string {
  // Normalize namespace hex
  const nsHex = namespaceUuid.replace(/-/g, '');
  if (nsHex.length !== 32) {
    throw new Error(`Invalid namespace UUID: ${namespaceUuid}`);
  }

  const nsBuffer = Buffer.from(nsHex, 'hex');
  const nameBuffer = Buffer.from(name, 'utf8');

  // SHA-1 hash over namespace bytes + name bytes
  const hash = crypto.createHash('sha1').update(Buffer.concat([nsBuffer, nameBuffer])).digest();

  // Set RFC 4122 version to 5 (0101 in bits 12-15 of time_hi_and_version)
  hash[6] = (hash[6] & 0x0f) | 0x50;

  // Set RFC 4122 variant to 1 (10xx in bits 6-7 of clock_seq_hi_and_reserved)
  hash[8] = (hash[8] & 0x3f) | 0x80;

  const hex = hash.toString('hex', 0, 16);
  return [
    hex.substring(0, 8),
    hex.substring(8, 12),
    hex.substring(12, 16),
    hex.substring(16, 20),
    hex.substring(20, 32),
  ].join('-');
}

/**
 * Registry to maintain and inspect deterministic identifier mappings.
 */
export class UuidRegistry {
  private authUidToUuidMap = new Map<string, string>();
  private uuidToAuthUidMap = new Map<string, string>();
  private docIdToUuidMap = new Map<string, string>();
  private uuidToDocIdMap = new Map<string, { collection: string; docId: string }>();

  /**
   * Maps and registers a Firebase Auth UID to a deterministic Supabase UUID.
   */
  public mapAuthUid(firebaseUid: string): string {
    if (!firebaseUid || typeof firebaseUid !== 'string') {
      throw new Error(`Cannot map empty or invalid Firebase Auth UID: ${firebaseUid}`);
    }

    const existing = this.authUidToUuidMap.get(firebaseUid);
    if (existing) {
      return existing;
    }

    // Scoped key ensuring no collision between auth IDs and other document collections
    const scopedName = `auth:${firebaseUid.trim()}`;
    const generatedUuid = generateUuidV5(scopedName, ZIRON_MIGRATION_NAMESPACE);

    this.authUidToUuidMap.set(firebaseUid, generatedUuid);
    this.uuidToAuthUidMap.set(generatedUuid, firebaseUid);
    return generatedUuid;
  }

  /**
   * Maps and registers a Firestore document string ID to a deterministic Supabase UUID.
   */
  public mapDocId(collection: string, docId: string): string {
    if (!docId || typeof docId !== 'string') {
      throw new Error(`Cannot map empty or invalid docId in collection ${collection}: ${docId}`);
    }

    const registryKey = `${collection}:${docId.trim()}`;
    const existing = this.docIdToUuidMap.get(registryKey);
    if (existing) {
      return existing;
    }

    const scopedName = `doc:${collection}:${docId.trim()}`;
    const generatedUuid = generateUuidV5(scopedName, ZIRON_MIGRATION_NAMESPACE);

    this.docIdToUuidMap.set(registryKey, generatedUuid);
    this.uuidToDocIdMap.set(generatedUuid, { collection, docId });
    return generatedUuid;
  }

  /**
   * Looks up the original Firebase Auth UID given a mapped Supabase UUID.
   */
  public getOriginalAuthUid(supabaseUuid: string): string | undefined {
    return this.uuidToAuthUidMap.get(supabaseUuid);
  }

  /**
   * Looks up the mapped Supabase UUID given a Firebase Auth UID.
   */
  public getSupabaseUuidForAuthUid(firebaseUid: string): string | undefined {
    return this.authUidToUuidMap.get(firebaseUid);
  }

  /**
   * Looks up original Firestore doc metadata given a mapped UUID.
   */
  public getOriginalDocId(supabaseUuid: string): { collection: string; docId: string } | undefined {
    return this.uuidToDocIdMap.get(supabaseUuid);
  }

  /**
   * Total number of mapped auth users.
   */
  public get authUserCount(): number {
    return this.authUidToUuidMap.size;
  }

  /**
   * Total number of mapped Firestore documents.
   */
  public get docIdCount(): number {
    return this.docIdToUuidMap.size;
  }

  /**
   * Clears all registered mappings.
   */
  public reset(): void {
    this.authUidToUuidMap.clear();
    this.uuidToAuthUidMap.clear();
    this.docIdToUuidMap.clear();
    this.uuidToDocIdMap.clear();
  }
}
