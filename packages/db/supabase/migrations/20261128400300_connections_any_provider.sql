-- external_connections for any remote-MCP connector, not only Griply (plan 2026-11-25, section 7:
-- one shared OAuth client). The provider is a connector id (lower case, as plugin ids are); which
-- connectors exist is decided by the code of the edition, not by the database. Additive: every
-- existing row ('griply') stays valid.

do $$
declare
  c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    join pg_attribute att on att.attrelid = con.conrelid and att.attnum = any (con.conkey)
    where con.conrelid = 'kortex.external_connections'::regclass
      and con.contype = 'c'
      and att.attname = 'provider'
  loop
    execute format('alter table kortex.external_connections drop constraint %I', c.conname);
  end loop;
end $$;

alter table kortex.external_connections
  add constraint external_connections_provider_check check (provider ~ '^[a-z][a-z0-9-]{1,40}$');

comment on table kortex.external_connections is
  'Sign-ins to outside tools over remote MCP with OAuth (one row per user and connector). Tokens live in secrets, readable by the service role only.';

notify pgrst, 'reload schema';
