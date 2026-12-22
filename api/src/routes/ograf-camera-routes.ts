import type { FastifyInstance } from 'fastify';
import { broadcasterOf, requireBroadcasterAuth } from '../auth.js';
import { collectors, matches, minio, streamMeta, type StreamMeta } from '../state.js';
import { appendFilmOgrafEvent, readFilmOgrafHistory } from '../films.js';
import { validateOgrafEvent, type OgrafEvent } from '../ograf-events.js';
import { readScoreboard, type SegmentScoreboard } from '../scoreboard.js';
import { OgrafAuthorityStore, ografAuthorityKey } from '../ograf-authority.js';
import { OgrafPiProof } from '../ograf-pi-proof.js';

export function hasSafeVideoFrame(record: SegmentScoreboard | undefined, time: number, duration: number): boolean {
  const anchor = record?.matchAnchors?.at(-1);
  if (!record || !anchor || anchor[0] !== record.last || anchor[1] === null ||
      Math.abs(time - anchor[1]) > 10000 || time + duration <= anchor[1]) return false;
  const values: Record<string, unknown> = {};
  for (const [at, name, value] of record.changes) if (at <= anchor[0]) values[name] = value;
  return values.synced === true && typeof values.own === 'number' && typeof values.opponent === 'number';
}

function isShow(event: OgrafEvent): event is OgrafEvent & { type: 'show-panel' | 'show-scoreboard' } {
  return event.type === 'show-panel' || event.type === 'show-scoreboard';
}

function acknowledgement(event: OgrafEvent) {
  return { id: event.id, ...(isShow(event) && { endsAtMs: event.matchTimeMs + (event.durationMs ?? 5000) }) };
}

/** Tie phase changes to the actual part being paused, resumed or stopped. */
async function observedTransition(id: string, meta: StreamMeta, event: OgrafEvent): Promise<boolean> {
  const pause = meta.pauses?.at(-1);
  const beginning = event.type === 'resume' || event.type === 'first-frame';
  if (event.type === 'pause' || event.type === 'timeout') {
    if (!meta.pausedAt || meta.stoppedAt || meta.pauseType !== (event.type === 'pause' ? 'period' : 'timeout')) return false;
  } else if (beginning) {
    if (!pause?.resumedAt || meta.pausedAt || meta.stoppedAt || pause.n + 1 !== meta.partNumber) return false;
  }
  const current = collectors.get(id)?.getScoreboard();
  const records = current?.length ? current : await readScoreboard(minio, id, meta.partNumber);
  const anchor = beginning ? records[0]?.matchAnchors?.[0] : records.at(-1)?.matchAnchors?.at(-1);
  if (!anchor || anchor[1] === null) return false;
  return Math.abs(event.matchTimeMs - anchor[1]) <= (beginning ? 1000 : 2000);
}

type Binding = { matchId: string; cameraId: string; piId: string; timebaseId: string };
// Fastify plugins share a server, but separate server instances must prove authority again.
const serverBindings = new WeakMap<object, Map<string, Binding>>();
function bindingsFor(app: FastifyInstance): Map<string, Binding> {
  let bindings = serverBindings.get(app.server);
  if (!bindings) { bindings = new Map(); serverBindings.set(app.server, bindings); }
  return bindings;
}

/** Best-effort confirmed end, verified against the same authority and video anchor as events. */
export async function saveConfirmedStopGraphic(app: FastifyInstance, id: string, meta: StreamMeta, by: string, body: unknown): Promise<boolean> {
  if (!by.startsWith('device:') || !meta.graphics?.cameraControlled || !meta.matchId || meta.cameraId !== by.slice(7)) return false;
  const event = validateOgrafEvent(body, meta.matchId);
  if (!event || event.type !== 'final' || event.cameraId !== by.slice(7)) return false;
  const binding = bindingsFor(app).get(id);
  const timebaseId = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).timebaseId : undefined;
  if (!binding || binding.matchId !== meta.matchId || binding.cameraId !== by.slice(7) || timebaseId !== binding.timebaseId) return false;
  if (!(await matches.summary(meta.matchId))) return false;
  const raw = await minio.readFileIfExists(ografAuthorityKey(meta.matchId));
  const authority = raw === null ? null : JSON.parse(raw);
  if (!authority || authority.matchId !== meta.matchId || authority.cameraId !== binding.cameraId || authority.piId !== binding.piId || authority.timebaseId !== binding.timebaseId) return false;
  const history = await readFilmOgrafHistory(id, meta.matchId);
  const existing = history.find(item => item.id === event.id);
  if (existing) return JSON.stringify(existing) === JSON.stringify(event);
  if (history.some(item => item.type === 'final') || !(await observedTransition(id, meta, event))) return false;
  await appendFilmOgrafEvent(id, meta.matchId, event);
  return true;
}

export default async function ografCameraRoutes(app: FastifyInstance) {
  const store = new OgrafAuthorityStore(minio);
  const proofs = new OgrafPiProof();
  // Require a fresh proof after a server restart.
  const generations = new Map<string, number>();
  const bindings = bindingsFor(app);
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
    const sample = proofs.verified(meta.matchId, by.slice(7), piId, request.body?.nonce, request.body?.payload, request.body?.signature);
    if (!sample || typeof sample.timebaseId !== 'string' || !sample.timebaseId.trim() || sample.timebaseId.length > 256 || !Number.isSafeInteger(sample.sampleTimeMs) || (sample.sampleTimeMs as number) < 0 || !Number.isSafeInteger(sample.replyTimeMs) || (sample.replyTimeMs as number) < (sample.sampleTimeMs as number)) return reply.code(403).send({ error: 'invalid_pi_proof' });
    const generation = (generations.get(request.params.id) ?? 0) + 1;
    generations.set(request.params.id, generation);
    bindings.delete(request.params.id);
    const authority = await store.claim(meta.matchId, by.slice(7), piId, { timebaseId: sample.timebaseId, originSampleTimeMs: sample.sampleTimeMs as number });
    const mapped = authority.piId === piId && authority.timebaseId === sample.timebaseId && Number.isSafeInteger(authority.originSampleTimeMs);
    if (mapped && authority.cameraId === by.slice(7) && generations.get(request.params.id) === generation) {
      bindings.set(request.params.id, { matchId: meta.matchId, cameraId: by.slice(7), piId, timebaseId: sample.timebaseId });
    }
    return reply.header('Cache-Control', 'no-store').send({ ...authority, controlling: mapped && authority.cameraId === by.slice(7), timeMappingAvailable: mapped });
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
    const raw = await minio.readFileIfExists(ografAuthorityKey(matchId));
    const authority = raw === null ? null : JSON.parse(raw);
    if (!authority || authority.matchId !== matchId || authority.cameraId !== by.slice(7)) {
      return reply.code(403).send({ error: 'forbidden' });
    }
    const binding = bindings.get(request.params.id);
    const timebaseId = (request.body && typeof request.body === 'object' && !Array.isArray(request.body))
      ? (request.body as Record<string, unknown>).timebaseId : undefined;
    if (!binding || binding.matchId !== matchId || binding.cameraId !== by.slice(7) ||
        binding.piId !== authority.piId || binding.timebaseId !== authority.timebaseId ||
        timebaseId !== binding.timebaseId) return reply.code(403).send({ error: 'invalid_timebase' });
    const event = validateOgrafEvent(request.body, matchId);
    if (!event || event.cameraId !== by.slice(7)) {
      return reply.code(400).send({ error: 'invalid_event' });
    }
    const history = await readFilmOgrafHistory(request.params.id, matchId);
    const existing = history.find((item) => item.id === event.id);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(event)) return reply.code(409).send({ error: 'event_id_conflict' });
      return reply.send(acknowledgement(existing));
    }
    if (history.some(item => item.type === 'final') || ((isShow(event) || event.type === 'close') && (meta.stoppedAt || meta.pausedAt))) {
      return reply.code(409).send({ error: 'match_not_playing' });
    }
    if (event.type === 'close') {
      const target = history.find((item) => item.id === event.targetId);
      if (!target || !isShow(target) || target.cameraId !== event.cameraId || event.matchTimeMs < target.matchTimeMs) {
        return reply.code(400).send({ error: 'invalid_target' });
      }
    } else if (isShow(event)) {
      const records = collectors.get(request.params.id)?.getScoreboard() ?? [];
      const record = records.at(-1);
      if (!hasSafeVideoFrame(record, event.matchTimeMs, event.durationMs ?? 5000)) {
        return reply.code(409).send({ error: 'unsynced_or_unsafe_score' });
      }
    } else if (!await observedTransition(request.params.id, meta, event)) {
      return reply.code(409).send({ error: 'unverified_transition' });
    }
    try {
      await appendFilmOgrafEvent(request.params.id, matchId, event);
    } catch (err) {
      if (err instanceof Error && err.message === 'OGraf event id already exists') return reply.code(409).send({ error: 'event_id_conflict' });
      throw err;
    }
    return reply.send(acknowledgement(event));
  });

}
