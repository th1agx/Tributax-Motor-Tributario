import { CanActivate, ExecutionContext, HttpException, Injectable, SetMetadata } from "@nestjs/common";
import { adminDisabled } from "./admin.guard.js";
import { adminIdentities, findAdmin, isAgentKey, type RequestWithActor } from "./admin-identity.js";

const AGENT_ALLOWED = "tributax:agent-allowed";
/** Marca as únicas rotas do catálogo que o agente de IA pode usar. */
export const AgentAllowed = (): MethodDecorator => SetMetadata(AGENT_ALLOWED, true);

/**
 * CatalogGuard (/v1/rules, ADR-012): admin (x-admin-key) faz tudo; o agente
 * (x-agent-key) só nas rotas @AgentAllowed. Quem é o ator vem SEMPRE da
 * credencial — nunca de um campo do body.
 */
@Injectable()
export class CatalogGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<RequestWithActor>();
    const adminKey = req.headers["x-admin-key"];
    const agentKey = req.headers["x-agent-key"];

    if (adminKey === undefined && agentKey !== undefined) {
      if (!isAgentKey(agentKey)) {
        throw new HttpException({ error: "UNAUTHORIZED", message: "x-agent-key inválida" }, 401);
      }
      if (Reflect.getMetadata(AGENT_ALLOWED, ctx.getHandler()) !== true) {
        throw new HttpException(
          { error: "FORBIDDEN", message: "o agente de IA só lê o catálogo e propõe rascunhos (ADR-012)" },
          403,
        );
      }
      req.tributaxActor = { id: "agent", kind: "AI_AGENT" };
      return true;
    }

    if (adminIdentities().length === 0) throw adminDisabled();
    const actor = findAdmin(adminKey ?? "");
    if (!actor) {
      throw new HttpException({ error: "UNAUTHORIZED", message: "x-admin-key inválida" }, 401);
    }
    req.tributaxActor = actor;
    return true;
  }
}
