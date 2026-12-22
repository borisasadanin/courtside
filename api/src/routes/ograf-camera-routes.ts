import type { FastifyInstance } from 'fastify';
import { broadcasterOf, requireBroadcasterAuth } from '../auth.js';
import { collectors, matches, minio, streamMeta } from '../state.js';
import { appendFilmOgrafEvent, readFilmOgrafHistory } from '../films.js';
import { validateOgrafEvent } from '../ograf-events.js';
import type { SegmentScoreboard } from '../scoreboard.js';
import { OgrafAuthorityStore } from '../ograf-authority.js';
import { OgrafPiProof } from '../ograf-pi-proof.js';

export function hasSafeVideoFrame(record: SegmentScoreboard | undefined, time: number, duration: number): boolean {
  const anchor = record?.matchAnchors?.at(-1);
  if (!record || !anchor || anchor[0] !== record.last || anchor[1] === null ||
      Math.abs(time - anchor[1]) > 10000 || time + duration <= anchor[1]) return false;
  const values: Record<string, unknown> = {};
  for (const [at, name, value] of record.changes) if (at <= anchor[0]) values[name] = value;
  return values.synced === true && typeof values.own === 'number' && typeof values.opponent === 'number';
}

export default async function ografCameraRoutes(app: FastifyInstance) {
  const store = new OgrafAuthorityStore(minio);
  const proofs = new OgrafPiProof();
  app.post<{ Params: { id: string }; Body: { piId?: unknown } }>('/api/streams/:id/ograf/challenge', async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    const by = await broadcasterOf(request);
    const meta = streamMeta.get(request.params.id);
    if (!by.startsWith('device:') || !meta?.graphics?.cameraControlled || meta.stoppedAt || meta.cameraId !== by.slice(7)) return reply.code(403).send({ error: 'forbidden' });
    const piId = request.body?.piId;
    if (typeof piId !== 'string' || !piId.trim() || piId.length > 256) return reply.code(400).send({ error: 'invalid_pi_id' });
    if (!meta.matchId || !(await matches.summary(meta.matchId))) return reply.code(400).send({ error: 'invalid_match' });
    const nonce = proofs.issue(meta.matchId, by.slice(7), piId);
    if (!nonce) return reply.code(403).send({ error: 'pi_not_provisioned' });
    return reply.header('Cache-Control', 'no-store').send({ nonce, expiresInMs: 60000 });
  });
  app.post<{ Params: { id: string }; Body: { piId?: unknown; nonce?: unknown; payload?: unknown; signature?: unknown } }>('/api/streams/:id/ograf/authority', async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    const by = await broadcasterOf(request);
    const meta = streamMeta.get(request.params.id);
    if (!by.startsWith('device:') || !meta?.graphics?.cameraControlled || meta.stoppedAt || meta.cameraId !== by.slice(7)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const piId = request.body?.piId;
    if (typeof piId !== 'string' || !piId.trim() || piId.length > 256) return reply.code(400).send({ error: 'invalid_pi_id' });
    if (!meta.matchId || !(await matches.summary(meta.matchId))) return reply.code(400).send({ error: 'invalid_match' });
    if (!proofs.consume(meta.matchId, by.slice(7), piId, request.body?.nonce, request.body?.payload, request.body?.signature)) return reply.code(403).send({ error: 'invalid_pi_proof' });
    const authority = await store.claim(meta.matchId, by.slice(7), piId);
    return reply.header('Cache-Control', 'no-store').send({ ...authority, controlling: authority.cameraId === by.slice(7) && authority.piId === piId });
  });
  app.post<{ Params: { id: string }; Body: unknown }>('/api/streams/:id/ograf/events', async (request, reply) => {
    if (!(await requireBroadcasterAuth(request, reply))) return;
    const by = await broadcasterOf(request);
    const meta = streamMeta.get(request.params.id);
    if (!by.startsWith('device:') || !meta?.graphics?.cameraControlled || meta.cameraId !== by.slice(7) || !meta.matchId) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const matchId = meta.matchId;
    if (!(await matches.summary(matchId))) return reply.code(400).send({ error: 'invalid_match' });
    const raw = await minio.readFileIfExists(`config/ograf-authority/${encodeURIComponent(matchId)}.json`);
    const authority = raw === null ? null : JSON.parse(raw);
    if (!authority || authority.matchId !== matchId || authority.cameraId !== by.slice(7)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const event = validateOgrafEvent(request.body, matchId);
    if (!event || !['show-panel', 'show-scoreboard', 'close'].includes(event.type) || event.cameraId !== by.slice(7)) {
      return reply.code(400).send({ error: 'invalid_event' });
    }
    const history = await readFilmOgrafHistory(request.params.id, matchId);
    const existing = history.find((item) => item.id === event.id);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(event)) return reply.code(409).send({ error: 'event_id_conflict' });
      return reply.send({ id: existing.id, ...(existing.type !== 'close' && { endsAtMs: existing.matchTimeMs + (existing.durationMs ?? 5000) }) });
    }
    if (meta.stoppedAt || meta.pausedAt || history.some(item => item.type === 'final')) return reply.code(409).send({ error: 'match_not_playing' });
    if (event.type === 'close') {
      const target = history.find((item) => item.id === event.targetId);
      if (!target || (target.type !== 'show-panel' && target.type !== 'show-scoreboard') || target.cameraId !== event.cameraId || event.matchTimeMs < target.matchTimeMs) {
        return reply.code(400).send({ error: 'invalid_target' });
      }
    } else {
      const records = collectors.get(request.params.id)?.getScoreboard() ?? [];
      const record = records.at(-1);
      if (!hasSafeVideoFrame(record, event.matchTimeMs, event.durationMs ?? 5000)) {
        return reply.code(409).send({ error: 'unsynced_or_unsafe_score' });
      }
    }
    try {
      await appendFilmOgrafEvent(request.params.id, matchId, event);
    } catch (err) {
      if (err instanceof Error && err.message === 'OGraf event id already exists') return reply.code(409).send({ error: 'event_id_conflict' });
      throw err;
    }
    return reply.send({ id: event.id, ...(event.type !== 'close' && { endsAtMs: event.matchTimeMs + (event.durationMs ?? 5000) }) });
  });

}
