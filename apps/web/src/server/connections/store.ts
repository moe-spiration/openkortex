import type { Json, KortexClient } from "@kortex/db";
import type { ConnectionRow, ConnectionSecrets, ConnectionStore } from "./remote-mcp";

/*
 * kortex.external_connections for one provider ("griply", ...). Needs the service role: the secrets
 * column is not readable by the signed-in user. Every query filters user_id.
 */

export function supabaseConnectionStore(service: () => KortexClient, PROVIDER = "griply"): ConnectionStore {
  return {
    async read(userId) {
      const { data, error } = await service()
        .from("external_connections")
        .select("server_url,status,access,secrets,connected_at")
        .eq("user_id", userId)
        .eq("provider", PROVIDER)
        .maybeSingle();
      if (error) throw new Error(`external_connections: ${error.message}`);
      if (!data) return null;
      return {
        server_url: data.server_url,
        status: data.status === "connected" ? "connected" : "pending",
        access: data.access === "write" ? "write" : data.access === "read" ? "read" : null,
        secrets: (data.secrets && typeof data.secrets === "object" && !Array.isArray(data.secrets) ? data.secrets : {}) as ConnectionSecrets,
        connected_at: data.connected_at,
      } satisfies ConnectionRow;
    },
    async save(userId, row) {
      const { error } = await service()
        .from("external_connections")
        .upsert(
          {
            user_id: userId,
            provider: PROVIDER,
            server_url: row.server_url,
            status: row.status,
            access: row.access,
            secrets: row.secrets as unknown as Json,
            connected_at: row.connected_at,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,provider" },
        );
      if (error) throw new Error(`external_connections: ${error.message}`);
    },
    async remove(userId) {
      const { error } = await service().from("external_connections").delete().eq("user_id", userId).eq("provider", PROVIDER);
      if (error) throw new Error(`external_connections: ${error.message}`);
    },
  };
}
