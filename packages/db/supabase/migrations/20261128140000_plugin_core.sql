-- Plugin core (plan 2026-11-25, section 3). Additive only, schema kortex only.
--
-- 1. user_settings.plugins: per-account state of the bundled plugins,
--    { "<id>": { "enabled": bool, "settings": { ... } } }. Only what the user changed is stored;
--    defaults come from the plugin manifest (packages/plugins). Code reads it tolerantly (a missing
--    column means "all defaults"), so the web app may deploy before this migration runs.
-- 2. folders.is_sensitive, tags.is_sensitive: entries in a sensitive folder (or below it) or with a
--    sensitive tag get no embeddings and no model call (no summary, no OCR), and stay out of the
--    agent's context, briefings, radar and insights.
-- 3. agent_standing_orders: besides a time schedule, a standing order can fire when an entry
--    arrives (trigger_kind 'item', optionally only of one type and/or with one tag).
-- 4. agent_jobs: origin 'event' (fired by such an order) and 'plugin' (a plugin hook), with the
--    plugin's id; skills are no longer a fixed list (plugins bring their own), only a slug.

-- 1. Plugin state ----------------------------------------------------------------------------------

alter table kortex.user_settings
  add column if not exists plugins jsonb not null default '{}'::jsonb;

alter table kortex.user_settings
  drop constraint if exists user_settings_plugins_check;
alter table kortex.user_settings
  add constraint user_settings_plugins_check check (jsonb_typeof(plugins) = 'object');

comment on column kortex.user_settings.plugins is
  'Plugin state: { id: { enabled, settings } }. Missing ids use the manifest defaults (packages/plugins).';

-- 2. Sensitive folders and tags --------------------------------------------------------------------

alter table kortex.folders
  add column if not exists is_sensitive boolean not null default false;
alter table kortex.tags
  add column if not exists is_sensitive boolean not null default false;

comment on column kortex.folders.is_sensitive is
  'Sensitive: entries in this folder and below get no embeddings, no model call and stay out of AI context.';
comment on column kortex.tags.is_sensitive is
  'Sensitive: entries with this tag (or a tag below it) get no embeddings, no model call and stay out of AI context.';

-- 3. Event triggers for standing orders ------------------------------------------------------------

alter table kortex.agent_standing_orders
  add column if not exists trigger_kind text not null default 'schedule';
alter table kortex.agent_standing_orders
  add column if not exists trigger_type text;
alter table kortex.agent_standing_orders
  add column if not exists trigger_tag text;

alter table kortex.agent_standing_orders
  drop constraint if exists agent_standing_orders_trigger_check;
alter table kortex.agent_standing_orders
  add constraint agent_standing_orders_trigger_check check (
    trigger_kind in ('schedule', 'item')
    and (trigger_type is null or trigger_type ~ '^[a-z][a-z0-9_]{0,40}$')
    and (trigger_tag is null or length(btrim(trigger_tag)) between 1 and 120)
  );

comment on column kortex.agent_standing_orders.trigger_kind is
  'schedule: runs at cadence/hour/weekday; item: runs when an entry arrives (trigger_type and trigger_tag narrow it; cadence/hour are then unused).';

-- 4. Jobs from events and plugins; skills as slugs -------------------------------------------------

alter table kortex.agent_jobs
  add column if not exists plugin_id text;

alter table kortex.agent_jobs
  drop constraint if exists agent_jobs_plugin_id_check;
alter table kortex.agent_jobs
  add constraint agent_jobs_plugin_id_check check (plugin_id is null or plugin_id ~ '^[a-z][a-z0-9-]{0,40}$');

alter table kortex.agent_jobs
  drop constraint if exists agent_jobs_origin_check;
alter table kortex.agent_jobs
  add constraint agent_jobs_origin_check check (origin in ('manual', 'standing', 'task', 'presort', 'event', 'plugin'));

alter table kortex.agent_jobs
  drop constraint if exists agent_jobs_skill_check;
alter table kortex.agent_jobs
  add constraint agent_jobs_skill_check check (skill is null or skill ~ '^[a-z][a-z0-9_-]{0,40}$');

alter table kortex.agent_standing_orders
  drop constraint if exists agent_standing_orders_skill_check;
alter table kortex.agent_standing_orders
  add constraint agent_standing_orders_skill_check check (skill is null or skill ~ '^[a-z][a-z0-9_-]{0,40}$');

create index if not exists idx_agent_standing_orders_item
  on kortex.agent_standing_orders (user_id) where trigger_kind = 'item' and enabled;

notify pgrst, 'reload schema';
