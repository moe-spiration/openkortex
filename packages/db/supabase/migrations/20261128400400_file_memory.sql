-- File memory (phase 3 of docs/plans/2026-11-25-plugin-plattform-und-ausbau.md, section 4 rule 3).
-- Additive only, schema kortex only. Runtime code tolerates every part missing (no file hits, no cards).
--
-- 1. kortex.source_files: the index of connected source folders (OneDrive, Google Drive, NAS ... as
--    folders on the PC). One row per file, addressed source-relatively (`source` + `path`, never an
--    absolute path of one PC). A DERIVED, REBUILDABLE CACHE written by md-sync's read-only scanner:
--    it is never the only place of a fact (the file itself is), so CLAUDE.md rule 2 (no proprietary
--    tables for knowledge) holds. Index tiers:
--      1 know        name, path, type, size, date, EXIF (no content read, hash null)
--      2 understand  plus full text and embeddings (source_file_chunks)
--      3 evaluate    plus OCR / short description / kind (contract, policy, receipt)
--    A file in a sensitive source folder is at most tier 1: only name and metadata reach the server.
-- 2. kortex.source_file_chunks: text chunks of tier-2/3 files with vector(1536) (same size and model
--    rule as item_chunks, metadata.embedding_model).
-- 3. kortex.match_source_files: hybrid search (full text + vector, RRF) over one user's files.
-- 4. Item type folder_card (one card per folder with tier-2 files, 60_Documents/Files/<source>/<path>.md)
--    and its system folder 60_Documents/Files.

-- 1. Index of source files ------------------------------------------------------------------------

create table if not exists kortex.source_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- source id of the md-sync mapping KORTEX_SOURCES ("onedrive"); "vault" is never indexed here
  source text not null check (source ~ '^[a-z][a-z0-9_-]{1,31}$' and source <> 'vault'),
  -- posix path inside the source, no leading slash
  path text not null check (length(path) between 1 and 1024 and path !~ '^/' and path !~ '(^|/)\.\.?(/|$)'),
  -- parent folder inside the source ('' = the source root)
  folder text not null default '' check (length(folder) <= 1024),
  name text not null check (length(name) between 1 and 255),
  ext text not null default '' check (length(ext) <= 16),
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  mtime timestamptz,
  -- "file:<sha-256 hex>" (same form as knowledge_items.content_hash of files); null for tier 1
  hash text check (hash is null or hash ~ '^file:[0-9a-f]{64}$'),
  tier smallint not null default 1 check (tier between 1 and 3),
  -- tier 3: what the document is ("contract", "policy", "receipt", ...) and one short sentence
  kind text check (kind is null or length(kind) <= 60),
  description text check (description is null or length(description) <= 500),
  -- tier 1: picture/video facts (taken_at, camera, width, height)
  exif jsonb not null default '{}'::jsonb check (jsonb_typeof(exif) = 'object'),
  -- OneDrive "free up space" / Files On-Demand placeholder: tier 1 only, never downloaded in bulk
  online_only boolean not null default false,
  sensitive boolean not null default false,
  folder_card_item_id uuid references kortex.knowledge_items (id) on delete set null,
  -- the normal typed entry this file became on touch (its original stays in the source folder)
  promoted_item_id uuid references kortex.knowledge_items (id) on delete set null,
  -- how often the copilot cited it (promotion after repeated citing)
  cite_count int not null default 0 check (cite_count >= 0),
  -- skill "Aufräumen": { name, folder, reason, state: proposed|confirmed|rejected|done|failed, at, error? }
  tidy jsonb check (tidy is null or jsonb_typeof(tidy) = 'object'),
  -- "evaluate this file" from search: md-sync runs tier 3 for it at the next pass (within the budget)
  evaluate_requested_at timestamptz,
  indexed_at timestamptz not null default now(),
  text_indexed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  fts tsvector generated always as (
    to_tsvector(
      'simple'::regconfig,
      regexp_replace(coalesce(path, ''), '[/_.\-]+', ' ', 'g') || ' ' || coalesce(kind, '') || ' ' || coalesce(description, '')
    )
  ) stored,
  unique (user_id, source, path)
);

create index if not exists idx_source_files_user_folder on kortex.source_files (user_id, source, folder);
create index if not exists idx_source_files_user_hash on kortex.source_files (user_id, hash) where hash is not null;
create index if not exists idx_source_files_fts on kortex.source_files using gin (fts);
create index if not exists idx_source_files_tidy on kortex.source_files (user_id) where tidy is not null;
create index if not exists idx_source_files_evaluate on kortex.source_files (user_id) where evaluate_requested_at is not null;

drop trigger if exists source_files_updated_at on kortex.source_files;
create trigger source_files_updated_at
  before update on kortex.source_files
  for each row execute function kortex.handle_updated_at();

alter table kortex.source_files enable row level security;
revoke all on kortex.source_files from anon;
grant select, insert, update, delete on kortex.source_files to authenticated;
grant all on kortex.source_files to service_role;

drop policy if exists "Users manage own source_files" on kortex.source_files;
create policy "Users manage own source_files" on kortex.source_files for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "kortex: allowlisted users only" on kortex.source_files;
create policy "kortex: allowlisted users only" on kortex.source_files as restrictive for all to authenticated
  using ((select kortex.is_allowed())) with check ((select kortex.is_allowed()));

comment on table kortex.source_files is
  'File memory: derived, rebuildable index of connected source folders (md-sync scanner). Never the only place of a fact.';

-- 2. Chunks of tier-2/3 files -----------------------------------------------------------------------

create table if not exists kortex.source_file_chunks (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references kortex.source_files (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  chunk_index int not null check (chunk_index >= 0),
  page_or_timestamp text check (page_or_timestamp is null or length(page_or_timestamp) <= 60),
  chunk_text text not null,
  embedding extensions.vector(1536),
  metadata jsonb not null default '{}'::jsonb,
  fts tsvector generated always as (to_tsvector('simple'::regconfig, chunk_text)) stored
);

create index if not exists idx_source_file_chunks_file on kortex.source_file_chunks (user_id, file_id);
create index if not exists idx_source_file_chunks_embedding
  on kortex.source_file_chunks using hnsw (embedding extensions.vector_cosine_ops);
create index if not exists idx_source_file_chunks_fts on kortex.source_file_chunks using gin (fts);

alter table kortex.source_file_chunks enable row level security;
revoke all on kortex.source_file_chunks from anon;
grant select, insert, update, delete on kortex.source_file_chunks to authenticated;
grant all on kortex.source_file_chunks to service_role;

drop policy if exists "Users manage own source_file_chunks" on kortex.source_file_chunks;
create policy "Users manage own source_file_chunks" on kortex.source_file_chunks for all to authenticated
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and exists (select 1 from kortex.source_files f where f.id = file_id)
  );

drop policy if exists "kortex: allowlisted users only" on kortex.source_file_chunks;
create policy "kortex: allowlisted users only" on kortex.source_file_chunks as restrictive for all to authenticated
  using ((select kortex.is_allowed())) with check ((select kortex.is_allowed()));

-- 3. Hybrid search over the files ---------------------------------------------------------------------
-- SECURITY INVOKER: RLS applies to authenticated callers (another user's id returns nothing); the
-- service role (MCP, API tokens) relies on p_user_id.

create or replace function kortex.match_source_files(
  p_user_id uuid,
  query_text text,
  query_embedding extensions.vector(1536) default null,
  match_count int default 10,
  filter_source text default null,
  filter_year int default null,
  filter_tier int default null,
  filter_folder text default null,
  filter_embedding_model text default null,
  rrf_k int default 60
)
returns table (
  file_id uuid,
  source text,
  path text,
  name text,
  ext text,
  tier smallint,
  size_bytes bigint,
  mtime timestamptz,
  kind text,
  description text,
  online_only boolean,
  sensitive boolean,
  promoted_item_id uuid,
  folder_card_item_id uuid,
  chunk_text text,
  page_or_timestamp text,
  combined_score double precision
)
language sql
stable
security invoker
set search_path = ''
as $$
with params as (
  select
    p_user_id as uid,
    case when coalesce(trim(query_text), '') = '' then null
         else websearch_to_tsquery('simple'::regconfig, query_text) end as tsq
),
scoped as (
  select f.*
  from kortex.source_files f, params p
  where p.uid is not null
    and f.user_id = p.uid
    and (filter_source is null or f.source = filter_source)
    and (filter_tier is null or f.tier >= filter_tier)
    and (filter_year is null or extract(year from f.mtime) = filter_year)
    and (filter_folder is null or f.folder = filter_folder
         or f.folder like replace(replace(replace(filter_folder, '\', '\\'), '%', '\%'), '_', '\_') || '/%')
),
vector_chunks as (
  select c.file_id, c.chunk_text, c.page_or_timestamp,
         c.embedding operator(extensions.<=>) query_embedding as distance
  from kortex.source_file_chunks c
  join scoped f on f.id = c.file_id
  where query_embedding is not null
    and c.embedding is not null
    and (filter_embedding_model is null or c.metadata ->> 'embedding_model' = filter_embedding_model)
  order by c.embedding operator(extensions.<=>) query_embedding
  limit match_count * 4
),
vector_matches as (
  select file_id, chunk_text, page_or_timestamp, row_number() over (order by distance) as rank_ix
  from (select distinct on (file_id) * from vector_chunks order by file_id, distance) best
  order by distance
  limit match_count * 2
),
chunk_fts as (
  select distinct on (c.file_id) c.file_id, c.chunk_text, c.page_or_timestamp, ts_rank_cd(c.fts, p.tsq) as r
  from kortex.source_file_chunks c
  join scoped f on f.id = c.file_id, params p
  where p.tsq is not null and c.fts @@ p.tsq
  order by c.file_id, ts_rank_cd(c.fts, p.tsq) desc
),
name_fts as (
  select f.id as file_id, null::text as chunk_text, null::text as page_or_timestamp, ts_rank_cd(f.fts, p.tsq) * 2 as r
  from scoped f, params p
  where p.tsq is not null and f.fts @@ p.tsq
),
fts_matches as (
  select file_id, chunk_text, page_or_timestamp, row_number() over (order by r desc) as rank_ix
  from (
    select distinct on (file_id) file_id, chunk_text, page_or_timestamp, r
    from (select * from chunk_fts union all select * from name_fts) u
    order by file_id, (chunk_text is null), r desc
  ) best
  order by r desc
  limit match_count * 2
),
listed as (
  -- no query: the newest files of the filter
  select f.id as file_id, null::text as chunk_text, null::text as page_or_timestamp,
         row_number() over (order by f.mtime desc nulls last) as rank_ix
  from scoped f, params p
  where p.tsq is null and query_embedding is null
  order by f.mtime desc nulls last
  limit match_count
),
combined as (
  select
    coalesce(v.file_id, t.file_id) as file_id,
    coalesce(v.chunk_text, t.chunk_text) as chunk_text,
    coalesce(v.page_or_timestamp, t.page_or_timestamp) as page_or_timestamp,
    (coalesce(1.0 / (rrf_k + v.rank_ix), 0.0) + coalesce(1.0 / (rrf_k + t.rank_ix), 0.0))::double precision as score
  from vector_matches v
  full outer join fts_matches t on v.file_id = t.file_id
  union all
  select l.file_id, l.chunk_text, l.page_or_timestamp, (1.0 / (rrf_k + l.rank_ix))::double precision from listed l
)
select
  f.id, f.source, f.path, f.name, f.ext, f.tier, f.size_bytes, f.mtime, f.kind, f.description,
  f.online_only, f.sensitive, f.promoted_item_id, f.folder_card_item_id, c.chunk_text, c.page_or_timestamp, c.score
from combined c
join kortex.source_files f on f.id = c.file_id
order by c.score desc
limit match_count;
$$;

grant execute on function kortex.match_source_files(uuid, text, extensions.vector, int, text, int, int, text, text, int)
  to authenticated, service_role;

-- 4. Item type folder_card and its folder ---------------------------------------------------------------

alter table kortex.knowledge_items drop constraint if exists knowledge_items_type_check;
alter table kortex.knowledge_items add constraint knowledge_items_type_check check (
  type in (
    'note', 'daily_note', 'article', 'meeting', 'video', 'podcast', 'recipe',
    'ai_chat', 'image', 'voice', 'pdf', 'epub', 'social',
    'email', 'bookmark', 'digest',
    'person', 'project', 'organization', 'concept', 'tool', 'asset', 'goal',
    'movie', 'book', 'product', 'place', 'snippet', 'inspiration', 'receipt', 'prompt', 'session',
    'decision', 'case', 'folder_card'
  )
);

create or replace function kortex._bootstrap_user(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'kortex._bootstrap_user: user id is required';
  end if;

  insert into kortex.user_settings (user_id)
  values (p_user_id)
  on conflict (user_id) do nothing;

  -- Top-level system folders
  insert into kortex.folders (user_id, parent_id, name, slug, folder_path, icon, sort_order, is_system_default)
  select p_user_id, null, f.name, f.slug, f.name, f.icon, f.sort_order, true
  from (values
    ('00_Inbox',       '00-inbox',       'inbox',          0),
    ('10_Notes',       '10-notes',       'notebook-pen',  10),
    ('20_Meetings',    '20-meetings',    'mic',           20),
    ('30_Clippings',   '30-clippings',   'scissors',      30),
    ('40_AI_Memories', '40-ai-memories', 'brain',         40),
    ('50_Recipes',     '50-recipes',     'chef-hat',      50),
    ('60_Documents',   '60-documents',   'file-text',     60),
    ('70_Objects',     '70-objects',     'boxes',         70),
    ('90_Digests',     '90-digests',     'newspaper',     90)
  ) as f (name, slug, icon, sort_order)
  on conflict (user_id, folder_path) do nothing;

  -- System sub-folders (same list as DOMAIN_OBJECT_FOLDERS + the typed folders in packages/db/src/type-registry.ts)
  insert into kortex.folders (user_id, parent_id, name, slug, folder_path, icon, sort_order, is_system_default)
  select p_user_id, p.id, c.name, c.slug, c.parent_path || '/' || c.name, c.icon, c.sort_order, true
  from (values
    ('10_Notes',       'Daily',         'daily',         'calendar-days',        0),
    ('10_Notes',       'Decisions',     'decisions',     'scale',                1),
    ('70_Objects',     'People',        'people',        'user',                 0),
    ('70_Objects',     'Projects',      'projects',      'folder-kanban',        1),
    ('70_Objects',     'Organizations', 'organizations', 'building-2',           2),
    ('70_Objects',     'Concepts',      'concepts',      'lightbulb',            3),
    ('70_Objects',     'Tools',         'tools',         'wrench',               4),
    ('70_Objects',     'Assets',        'assets',        'gem',                  5),
    ('70_Objects',     'Goals',         'goals',         'target',               6),
    ('30_Clippings',   'Movies',        'movies',        'clapperboard',         0),
    ('30_Clippings',   'Products',      'products',      'shopping-bag',         1),
    ('30_Clippings',   'Places',        'places',        'map-pin',              2),
    ('30_Clippings',   'Inspiration',   'inspiration',   'sparkles',             3),
    ('30_Clippings',   'Sessions',      'sessions',      'layout-list',          4),
    ('40_AI_Memories', 'Prompts',       'prompts',       'message-square-code',  0),
    ('40_AI_Memories', 'Snippets',      'snippets',      'code',                 1),
    ('60_Documents',   'Books',         'books',         'book-marked',          0),
    ('60_Documents',   'Receipts',      'receipts',      'receipt',              1),
    ('60_Documents',   'Cases',         'cases',         'briefcase',            2),
    ('60_Documents',   'Files',         'files',         'folder-open',          3)
  ) as c (parent_path, name, slug, icon, sort_order)
  join kortex.folders p
    on p.user_id = p_user_id and p.folder_path = c.parent_path
  on conflict (user_id, folder_path) do nothing;
end;
$$;

-- Existing users: the folder of the folder cards (idempotent; only users that were bootstrapped already).
insert into kortex.folders (user_id, parent_id, name, slug, folder_path, icon, sort_order, is_system_default)
select p.user_id, p.id, 'Files', 'files', '60_Documents/Files', 'folder-open', 3, true
from kortex.folders p
where p.folder_path = '60_Documents' and p.is_system_default
on conflict (user_id, folder_path) do nothing;

notify pgrst, 'reload schema';
