-- MCP scopes on personal tokens (plan 2026-11-25, section 7, phase 4). Additive only, schema kortex only.
--
-- The MCP server knows five scopes: read, write, sections, receipts, twin (packages/mcp-server/src/scopes.ts).
-- OAuth tokens carry them in their `scope` claim (an old token with scope "kortex" keeps full access:
-- every scope except twin). Personal API tokens (kortex.api_tokens) carry them as "mcp:<scope>" in
-- `scopes`; a token without any "mcp:" scope cannot reach the MCP server (existing capture tokens stay
-- as they are). twin is only ever given explicitly.
--
-- 1. The owner may change the scopes of their own tokens (the settings show and edit the MCP scopes).
-- 2. kortex.mcp_token_auth(token): the MCP server trades a raw personal token for its owner and scopes.
--    It takes the raw token (not the hash), hashes it here, answers only for active tokens with an
--    "mcp:" scope and touches last_used_at at most once a minute. Security definer, so the MCP server
--    needs no service-role key; it calls it with a short-lived token of its own (role authenticated).

grant update (revoked_at, scopes) on kortex.api_tokens to authenticated;

create or replace function kortex.mcp_token_auth(p_token text)
returns table (token_id uuid, user_id uuid, scopes text[])
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if p_token is null or p_token !~ '^kx_[A-Za-z0-9_-]{43}$' then
    return;
  end if;
  select t.id, t.user_id, t.scopes, t.last_used_at
    into r
    from kortex.api_tokens t
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and t.revoked_at is null
     and (t.expires_at is null or t.expires_at > now());
  if not found then
    return;
  end if;
  if not exists (select 1 from unnest(r.scopes) s where s like 'mcp:%') then
    return;
  end if;
  if r.last_used_at is null or r.last_used_at < now() - interval '1 minute' then
    update kortex.api_tokens set last_used_at = now() where id = r.id;
  end if;
  token_id := r.id;
  user_id := r.user_id;
  scopes := array(select s from unnest(r.scopes) s where s like 'mcp:%');
  return next;
end;
$$;

revoke all on function kortex.mcp_token_auth(text) from public, anon;
grant execute on function kortex.mcp_token_auth(text) to authenticated, service_role;

comment on function kortex.mcp_token_auth(text) is
  'MCP server: raw personal token (kx_...) -> owner and MCP scopes, only for active tokens with an mcp: scope.';

notify pgrst, 'reload schema';
