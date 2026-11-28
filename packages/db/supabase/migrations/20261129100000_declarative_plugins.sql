-- Declarative plugins (plan 2026-11-25, decision 1 and phase 6). Additive only, schema kortex only.
--
-- user_settings.declarative_plugins: the account's plugins without code, one JSON manifest each
-- (packages/plugins/src/declarative.ts): { "<id>": { "manifest": {...}, "source": "vault" | "upload",
-- "file": "<name>.json", "enabled": bool, "installed_at": "<iso>" } }. They contribute agent skills,
-- item templates and remote-MCP connector definitions only; nothing in them is executed. Vault plugins
-- come from <vault>/.kortex/plugins/*.json (md-sync), uploads from Settings > Plugins. Removing one
-- never deletes entries. Code reads the column tolerantly (a missing column means "none"), so the apps
-- may deploy before this migration runs. A separate column, so the writers of `plugins` (web, Android)
-- can never drop a manifest by sending their state back.

alter table kortex.user_settings
  add column if not exists declarative_plugins jsonb not null default '{}'::jsonb;

alter table kortex.user_settings
  drop constraint if exists user_settings_declarative_plugins_check;
alter table kortex.user_settings
  add constraint user_settings_declarative_plugins_check check (
    jsonb_typeof(declarative_plugins) = 'object' and pg_column_size(declarative_plugins) < 2000000
  );

comment on column kortex.user_settings.declarative_plugins is
  'Declarative plugins (no code): { id: { manifest, source, file, enabled, installed_at } }. Validated by packages/plugins (declarative.ts).';

notify pgrst, 'reload schema';
