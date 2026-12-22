import type { FastifyInstance } from 'fastify';
import { broadcasterOf, requireBroadcasterAuth } from '../auth.js';
import { matches, minio, streamMeta } from '../state.js';
import { OgrafAuthorityStore } from '../ograf-authority.js';

export default async function ografCameraRoutes(app: FastifyInstance) {
  const store = new OgrafAuthorityStore(minio);
  app.post<{ Params: { id: string }; Body: { piId?: unknown } }>('/api/streams/:id/ograf/authority', async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    const by = await broadcasterOf(request);
    const meta = streamMeta.get(request.params.id);
    if (!by.startsWith('device:') || !meta || meta.stoppedAt || meta.cameraId !== by.slice(7)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const piId = request.body?.piId;
    if (typeof piId !== 'string' || !piId.trim() || piId.length > 256) return reply.code(400).send({ error: 'invalid_pi_id' });
    if (!meta.matchId || !(await matches.summary(meta.matchId))) return reply.code(400).send({ error: 'invalid_match' });
    const authority = await store.claim(meta.matchId, by.slice(7), piId);
    return reply.header('Cache-Control', 'no-store').send({ ...authority, controlling: authority.cameraId === by.slice(7) && authority.piId === piId });
  });
}
