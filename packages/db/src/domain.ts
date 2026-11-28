// Domain vocabulary shared by web, md-sync, mcp-server and ai-core.
// Type values mirror the CHECK constraint in supabase/migrations (test: type-registry.test.ts).
import { NEW_TYPED_TYPES, REGISTERED_TYPES, TYPE_REGISTRY, type RegisteredType } from "./type-registry";

// The type list lives in the type registry (type-registry.ts); only derived here.
export const KNOWLEDGE_ITEM_TYPES = REGISTERED_TYPES;
export type KnowledgeItemType = RegisteredType;

export const DOMAIN_OBJECT_TYPES = [
  "person",
  "project",
  "organization",
  "concept",
  "tool",
  "asset",
  "goal",
] as const;
export type DomainObjectType = (typeof DOMAIN_OBJECT_TYPES)[number];

export const isDomainObjectType = (type: string): type is DomainObjectType =>
  (DOMAIN_OBJECT_TYPES as readonly string[]).includes(type);

export const ITEM_STATUSES = ["inbox", "processing", "processed", "error", "archived"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const ACTION_ITEM_STATUSES = ["open", "in_progress", "done", "cancelled"] as const;
export type ActionItemStatus = (typeof ACTION_ITEM_STATUSES)[number];

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

// --- Per-type metadata (YAML frontmatter `metadata:` and the `metadata` JSONB) ---
// All fields are optional: objects are created from partial AI extraction or by hand.

export interface PersonMetadata {
  role?: string;
  organization?: string;
  relationship?: string;
  contact_info?: Record<string, string>;
}

export interface ProjectMetadata {
  project_status?: string;
  priority?: Priority;
  target_date?: string; // ISO date
  tech_stack?: string[];
  repo_or_url?: string;
}

export interface OrganizationMetadata {
  industry?: string;
  org_type?: string;
  location?: string;
  website?: string;
  key_contacts?: string[];
}

export interface ConceptMetadata {
  category?: string;
  maturity?: string;
  related_tools?: string[];
}

export interface ToolMetadata {
  tool_category?: string;
  usage_status?: string;
  pricing?: string;
  url?: string;
}

export interface AssetMetadata {
  asset_type?: string;
  location?: string;
  status?: string;
  monthly_value?: number;
  /** Possessions plugin: when and where it was bought, warranty, serial number, manual. */
  purchase_date?: string;
  merchant?: string;
  warranty_until?: string;
  serial_number?: string;
  /** Link or source-relative reference (vault:..., https://...) to the manual. */
  manual?: string;
  /** Receipts (knowledge_items.id) of the purchase. */
  receipt_ids?: string[];
  /** References to records in outside tools (e.g. a contract in a finance tool); read only here. */
  external_refs?: string[];
}

export interface GoalMetadata {
  goal_timeframe?: string;
  target_metric?: string;
  progress_pct?: number; // 0-100
  status?: string;
}

export interface DomainObjectMetadataMap {
  person: PersonMetadata;
  project: ProjectMetadata;
  organization: OrganizationMetadata;
  concept: ConceptMetadata;
  tool: ToolMetadata;
  asset: AssetMetadata;
  goal: GoalMetadata;
}
export type DomainObjectMetadata<T extends DomainObjectType = DomainObjectType> =
  DomainObjectMetadataMap[T];

// --- Zero-setup vault folders (created by kortex.bootstrap_user()) ---

export const DOMAIN_OBJECT_FOLDERS = Object.fromEntries(
  DOMAIN_OBJECT_TYPES.map((t) => [t, TYPE_REGISTRY[t].folder]),
) as Record<DomainObjectType, string>;

/** Folders of the top-level tree and the fixed sub-folders, without the per-type folders. */
const BASE_FOLDERS = [
  "00_Inbox",
  "10_Notes",
  "10_Notes/Daily",
  "20_Meetings",
  "30_Clippings",
  "40_AI_Memories",
  "50_Recipes",
  "60_Documents",
  "70_Objects",
] as const;

export const SYSTEM_FOLDER_PATHS = [
  ...BASE_FOLDERS,
  ...Object.values(DOMAIN_OBJECT_FOLDERS),
  ...NEW_TYPED_TYPES.map((t) => TYPE_REGISTRY[t].folder),
  TYPE_REGISTRY.folder_card.folder,
  "90_Digests",
] as const;

/** Default vault folder per type (fallback of the auto-organizer). */
export const DEFAULT_FOLDER_BY_TYPE = Object.fromEntries(
  REGISTERED_TYPES.map((t) => [t, TYPE_REGISTRY[t].folder]),
) as Record<KnowledgeItemType, string>;

export const STORAGE_BUCKETS = {
  documents: "kortex-documents",
  media: "kortex-media",
  audio: "kortex-audio",
} as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[keyof typeof STORAGE_BUCKETS];

/** Bucket of an original by its type when its path does not name one (the split the ingest and the adapters use). */
export function bucketForMime(mime: string | null | undefined): StorageBucket {
  if (mime?.startsWith("audio/")) return STORAGE_BUCKETS.audio;
  if (mime?.startsWith("image/")) return STORAGE_BUCKETS.media;
  return STORAGE_BUCKETS.documents;
}

/** Bucket + key of an entry's original: the bucket the path names, else the one its mime type goes to. */
export function originalStorageLocation(p: string | null | undefined, mime: string | null | undefined): { bucket: string; key: string } | null {
  return p ? splitStoragePath(p, bucketForMime(mime)) : null;
}

/** Object keys must start with the owner's user id (enforced by storage RLS). */
export const storagePath = (userId: string, ...parts: string[]) => [userId, ...parts].join("/");

/** `knowledge_items.file_storage_path` -> bucket + object key (a first segment `kortex-*` names its bucket). */
export function splitStoragePath(p: string, defaultBucket: string = STORAGE_BUCKETS.documents): { bucket: string; key: string } | null {
  const clean = p.trim().replace(/^\/+/, "");
  if (!clean) return null;
  const slash = clean.indexOf("/");
  const first = slash === -1 ? clean : clean.slice(0, slash);
  if (first.startsWith("kortex-") && slash !== -1) {
    const key = clean.slice(slash + 1);
    return key ? { bucket: first, key } : null;
  }
  return { bucket: defaultBucket, key: clean };
}
