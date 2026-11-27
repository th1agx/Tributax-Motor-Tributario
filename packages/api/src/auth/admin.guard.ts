import { CanActivate, ExecutionContext, HttpException, Injectable } from "@nestjs/common";
import { adminIdentities, findAdmin, type RequestWithActor } from "./admin-identity.js";

/**
 * AdminGuard: protege rotas de administração (/v1/tenants, /v1/webhooks) com
 * keys próprias, distintas das keys de tenant — um cliente jamais administra
 * outros clientes. Sem chave configurada, a administração fica DESABILITADA
 * (fail closed), nunca aberta.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    if (adminIdentities().length === 0) throw adminDisabled();
    const req = ctx.switchToHttp().getRequest<RequestWithActor>();
    const actor = findAdmin(req.headers["x-admin-key"] ?? "");
    if (!actor) {
      throw new HttpException({ error: "UNAUTHORIZED", message: "x-admin-key inválida" }, 401);
    }
    req.tributaxActor = actor;
    return true;
  }
}

export function adminDisabled(): HttpException {
  return new HttpException(
    { error: "ADMIN_DISABLED", message: "administração desabilitada — configure TRIBUTAX_ADMIN_KEY ou TRIBUTAX_ADMIN_KEYS" },
    403,
  );
}
