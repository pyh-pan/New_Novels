import { Hono } from "hono";
import type { SessionMe } from "@new-novels/contracts";
import { okJson, requirePrincipal, type ApiEnv } from "../middleware/types";

export function createSessionRoutes(): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>();

  routes.get("/me", (c) => {
    const principal = requirePrincipal(c);
    const ports = c.get("ports");

    const payload: SessionMe = {
      user: {
        id: principal.userId,
        displayName: principal.displayName,
        handle: principal.handle,
        email: principal.email,
        avatarUrl: principal.avatarUrl,
        role: principal.role
      },
      authMode: principal.authMode,
      capabilities: {
        textAiEnabled: ports.llm.isEnabled(),
        imageAiEnabled: ports.imageGen.isEnabled(),
        studioEnabled: true,
        directBlobUpload: ports.blobs.supportsDirectUpload,
        maxSourceUploadBytes: ports.config.maxSourceUploadBytes,
        maxPackageUploadBytes: ports.config.maxPackageUploadBytes,
        supportedAuthProviders: ports.auth.supportedProviders
      }
    };

    return okJson(c, payload, 200);
  });

  return routes;
}
