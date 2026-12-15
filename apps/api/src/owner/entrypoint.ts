import { WorkerEntrypoint } from 'cloudflare:workers';
import type { Env } from '../env';
import { createOwnerApp } from './app';

/** Service-binding entrypoint for the owner console worker; the only way in to the owner API. */
export class OwnerApi extends WorkerEntrypoint<Env> {
  override fetch(req: Request): Promise<Response> {
    return Promise.resolve(createOwnerApp().fetch(req, this.env, this.ctx));
  }
}
