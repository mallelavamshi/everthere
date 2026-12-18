// Production-launch probe: can this Napster account create a v2 digital twin from a photo?
// Run from scripts/:  pnpm exec tsx napster/probeTwin.ts <pictureUrl> [videoUrl]
// WARNING: creates a real Napster companion (externalClientId 'probe'). Prints only status / error code / id, never the key.
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { napster, NapsterError } from '../../apps/api/src/napster/client';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env'), quiet: true });

async function main() {
  const key = process.env.NAPSTER_API_KEY;
  if (!key) throw new Error('NAPSTER_API_KEY missing in .env');
  const [pictureUrl, videoUrl] = process.argv.slice(2);
  if (!pictureUrl) throw new Error('usage: probeTwin.ts <pictureUrl> [videoUrl]');
  const n = napster(key);

  const ethnicities = await n.listEthnicities();
  console.log(`ethnicities (${ethnicities.length}):`, ethnicities.join(', '));

  try {
    const r = await n.createDigitalTwin({
      firstName: 'Probe',
      lastName: 'Twin',
      description: 'EverThere probe digital twin',
      gender: 'female',
      ethnicity: ethnicities[0] ?? 'other',
      externalClientId: 'probe',
      pictureUrl,
      ...(videoUrl ? { videoUrl } : {}),
      version: 'v2',
    });
    console.log('ok, id =', r.id);
  } catch (e) {
    if (e instanceof NapsterError) {
      console.log(`failed: ${e.code} (HTTP ${e.status})`);
      process.exitCode = 1;
    } else throw e;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : 'probe failed');
  process.exit(1);
});
