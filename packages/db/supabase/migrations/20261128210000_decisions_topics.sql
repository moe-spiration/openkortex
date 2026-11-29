-- Topic pages and the decision journal (plan 2026-11-25, section 5). Additive only, schema kortex only.
--
-- 1. knowledge_items.type accepts 'decision' (plugin "decisions"). Its fields live in metadata JSONB
--    (+ YAML frontmatter) like every typed item, see packages/db/src/type-registry.ts (single source).
-- 2. _bootstrap_user also creates 10_Notes/Decisions; existing users get the folder below.
-- 3. topic_similarity: how close a new entry is to each topic page (type 'concept'), from the
--    embeddings of their chunks. Used by the hook of the plugin "topics" as its cheap filter; the app
--    falls back to tags only while this function does not exist yet.
-- RLS is unchanged (auth.uid() = user_id on every touched table). Idempotent, drops no data.

-- 1. type CHECK ------------------------------------------------------------------------------------
alter table kortex.knowledge_items drop constraint if exists knowledge_items_type_check;
alter table kortex.knowledge_items add constraint knowledge_items_type_check check (
  type in (
    'note', 'daily_note', 'article', 'meeting', 'video', 'podcast', 'recipe',
    'ai_chat', 'image', 'voice', 'pdf', 'epub', 'social',
    'email', 'bookmark', 'digest',
    'person', 'project', 'organization', 'concept', 'tool', 'asset', 'goal',
    'movie', 'book', 'product', 'place', 'snippet', 'inspiration', 'receipt', 'prompt', 'session',
    'decision'
  )
);

-- 2. system folder of the decision journal ---------------------------------------------------------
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
    ('60_Documents',   'Receipts',      'receipts',      'receipt',              1)
  ) as c (parent_path, name, slug, icon, sort_order)
  join kortex.folders p
    on p.user_id = p_user_id and p.folder_path = c.parent_path
  on conflict (user_id, folder_path) do nothing;
end;
$$;

-- Existing users: add the new system folder (idempotent; only users that were bootstrapped already).
insert into kortex.folders (user_id, parent_id, name, slug, folder_path, icon, sort_order, is_system_default)
select p.user_id, p.id, 'Decisions', 'decisions', '10_Notes/Decisions', 'scale', 1, true
from kortex.folders p
where p.folder_path = '10_Notes' and p.is_system_default
on conflict (user_id, folder_path) do nothing;

-- 3. topic proximity -------------------------------------------------------------------------------
-- Best cosine similarity between the centroid of the entry's chunks and any chunk of each topic page
-- of the same user. Security invoker: RLS applies to the caller; p_user_id scopes service-role calls.
create or replace function kortex.topic_similarity(
  p_user_id uuid,
  p_item_id uuid,
  p_min_similarity real default 0.78,
  p_limit int default 5
)
returns table (topic_id uuid, similarity real)
language sql
stable
security invoker
set search_path = ''
as $$
  with probe as (
    select extensions.avg(c.embedding) as v
    from kortex.item_chunks c
    where c.user_id = p_user_id and c.item_id = p_item_id and c.embedding is not null
  ),
  topics as (
    select k.id
    from kortex.knowledge_items k
    where k.user_id = p_user_id and k.type = 'concept' and k.status <> 'archived' and k.id <> p_item_id
  ),
  sims as (
    select ch.item_id as topic_id, max(1 - (ch.embedding operator(extensions.<=>) p.v)) as sim
    from probe p
    join kortex.item_chunks ch on ch.user_id = p_user_id and ch.embedding is not null
    join topics t on t.id = ch.item_id
    where p.v is not null
    group by ch.item_id
  )
  select s.topic_id, s.sim::real
  from sims s
  where s.sim >= p_min_similarity
  order by s.sim desc
  limit greatest(1, least(p_limit, 20));
$$;
revoke execute on function kortex.topic_similarity(uuid, uuid, real, int) from public, anon;
grant execute on function kortex.topic_similarity(uuid, uuid, real, int) to authenticated, service_role;

notify pgrst, 'reload schema';
