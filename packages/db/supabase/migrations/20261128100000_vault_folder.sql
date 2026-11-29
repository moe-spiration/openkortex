-- "Ein Ordner, eine Wahrheit" (phase 2 of docs/plans/2026-11-25-plugin-plattform-und-ausbau.md).
-- Additive only, schema kortex only. Runtime code tolerates both parts missing (defaults).
--
-- 1. user_settings.vault_options: folder settings of the account
--      { filing_template: "{date} {kind} {counterparty} {subject}",
--        display_cache: { enabled: true, days: 30, max_mb: 2048 } }
--    Validated in code (@kortex/db vault-options.ts); a broken value falls back to the defaults.
--
-- 2. kortex.original_cache: operational state of the display cache, one row per original that has
--    a copy in Storage (kortex-documents). Derived bookkeeping, not knowledge (the knowledge is the
--    entry's Markdown plus the original in the user's folder), so it may be lost on a move.
--      cached     the original is in Storage
--      pruned     removed from Storage after md-sync confirmed it in the folder (display cache rules)
--      requested  someone opened a pruned original: md-sync uploads it again and sets 'cached'
--    md-sync listens on Realtime for 'requested' and also polls on its reconcile interval.
--    Safety: a Storage copy is pruned only when md-sync recently found the same bytes in the folder
--    (verified_at, verified_hash) AND the Storage object has these bytes too (storage_hash), both equal
--    to metadata.original.hash (@kortex/db vault-options.ts prunable). Any doubt keeps the copy.

alter table kortex.user_settings
  add column if not exists vault_options jsonb not null default '{}'::jsonb;

comment on column kortex.user_settings.vault_options is
  'Folder settings: filing_template (dropzone file names) and display_cache {enabled, days, max_mb}. See @kortex/db vault-options.ts.';

create table if not exists kortex.original_cache (
  item_id uuid primary key references kortex.knowledge_items (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  state text not null default 'cached' check (state in ('cached', 'pruned', 'requested')),
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  opened_at timestamptz,
  pruned_at timestamptz,
  requested_at timestamptz,
  uploaded_at timestamptz,
  verified_at timestamptz,
  verified_hash text,
  storage_hash text,
  updated_at timestamptz not null default now()
);

-- The table may exist from an earlier run of this (then unreleased) migration.
alter table kortex.original_cache add column if not exists verified_at timestamptz;
alter table kortex.original_cache add column if not exists verified_hash text;
alter table kortex.original_cache add column if not exists storage_hash text;

create index if not exists idx_original_cache_user_state on kortex.original_cache (user_id, state);

alter table kortex.original_cache enable row level security;
revoke all on kortex.original_cache from anon;
grant select, insert, update, delete on kortex.original_cache to authenticated;
grant all on kortex.original_cache to service_role;

drop policy if exists "Users manage own original_cache" on kortex.original_cache;
create policy "Users manage own original_cache" on kortex.original_cache for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "kortex: allowlisted users only" on kortex.original_cache;
create policy "kortex: allowlisted users only" on kortex.original_cache as restrictive for all to authenticated
  using ((select kortex.is_allowed())) with check ((select kortex.is_allowed()));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'kortex' and tablename = 'original_cache'
    ) then
    alter publication supabase_realtime add table kortex.original_cache;
  end if;
end $$;
