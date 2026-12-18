import type { MiddlewareHandler } from 'hono';
import type { Env } from '../env';
import { apiError } from '../http';
import type { Staff } from './audit';

export type OwnerVars = { staff: Staff };
export type OwnerAppEnv = { Bindings: Env; Variables: OwnerVars };

export function requireRole(...roles: Staff['role'][]): MiddlewareHandler<OwnerAppEnv> {
  return async (c, next) => {
    if (!roles.includes(c.get('staff').role)) throw apiError('FORBIDDEN', 'Not allowed for your role');
    await next();
  };
}
