import type { ServerConfig } from './config.js';
import type { OrgRole, Repositories } from './db/types.js';
import type { Logger } from './logger.js';
import type { AiProvider } from './modules/ai/provider.js';

export interface Principal {
  userId: string;
  email?: string;
  /** Dev-auth only: synthesized org context from headers. */
  devOrgId?: string;
  devRole?: OrgRole;
}

export interface AppVariables {
  config: ServerConfig;
  repos: Repositories;
  ai: AiProvider;
  log: Logger;
  requestId: string;
  principal: Principal | null;
  orgRole: OrgRole | null;
}
