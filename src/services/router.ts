import { types } from 'mediasoup';
import { constants } from '../constants.js';
import { MediaProducer, MediaRouter, MediaTransport } from '../entities/index.js';
import { fetchApi } from '../utils/api.js';
import { BaseService, ServiceError } from './base.js';
import { WorkerService } from './worker.js';

// In-flight pipe setups keyed by `${routerId}:${producerId}`, shared across all
// requests (module-level because a new RouterService is created per request).
// Guarantees exactly ONE network call creates the pipe and that other
// concurrent consumers on the same router wait for it to be READY before they
// proceed to `consume` (so they don't hit a producer that isn't piped yet).
const pipeInFlight = new Map<string, Promise<void>>();

export class RouterService extends BaseService {
  async createForRoom(data: { roomId: string }): Promise<{
    id: string;
    rtpCapabilities: types.RtpCapabilities;
  }> {
    const worker = await this.createService(WorkerService).getFor(
      constants.CONSUMER
    );
    const result = await fetchApi({
      host: worker.apiHost,
      port: worker.apiPort,
      path: '/routers',
      method: 'POST',
      data: { pid: worker.pid },
    });

    const mediaRouter = new MediaRouter();
    mediaRouter.id = result.id;
    mediaRouter.workerId = worker.id;
    Object.assign(mediaRouter, data);
    try {
      await this.entityManager.getRepository(MediaRouter).save(mediaRouter);
    } catch (e) {
      // Clean up the slave-side router we just created regardless of cause.
      await fetchApi({
        host: worker.apiHost,
        port: worker.apiPort,
        path: '/routers/:routerId',
        method: 'DELETE',
        data: { routerId: result.id },
      }).catch(() => {});
      // A concurrent request may have already created this room's router on the
      // same worker (unique (workerId, roomId)). Reuse it instead of failing.
      if (this.isUniqueViolation(e)) {
        const existing = await this.entityManager
          .getRepository(MediaRouter)
          .findOne({ where: { roomId: data.roomId, workerId: worker.id } });
        if (existing) {
          const got = await fetchApi({
            host: worker.apiHost,
            port: worker.apiPort,
            path: '/routers/:routerId',
            method: 'GET',
            data: { routerId: existing.id },
          });
          return { ...got, id: existing.id };
        }
      }
      throw new ServiceError(404, 'Room not found');
    }
    return result;
  }

  async getForRoom(data: { roomId: string }): Promise<{
    id: string;
    rtpCapabilities: types.RtpCapabilities;
  } | null> {
    const router = await this.entityManager
      .createQueryBuilder(MediaRouter, 'router')
      .leftJoinAndSelect('router.worker', 'worker')
      .where('router.roomId = :roomId', { roomId: data.roomId })
      .andWhere('worker.transportCount < worker.maxTransport')
      .orderBy('worker.transportCount', 'ASC')
      .getOne();
    if (router) {
      const result = await fetchApi({
        host: router.worker.apiHost,
        port: router.worker.apiPort,
        path: '/routers/:routerId',
        method: 'GET',
        data: { routerId: router.id },
      });
      return { ...result, id: router.id };
    }
    return null;
  }

  // In-flight pipe setups keyed by `${routerId}:${producerId}` (see module-level
  // `pipeInFlight`). Guarantees exactly ONE network call creates the pipe and
  // that other concurrent consumers on the same router wait for it to be READY
  // before they proceed to `consume` (so they don't hit a producer that isn't
  // piped yet).
  async checkToPipe(data: { routerId: string; producerId: string }) {
    const router = await this.get({ routerId: data.routerId });
    // Already piped (persisted, survives restarts): nothing to do.
    if (router.pipedProducers.includes(data.producerId)) {
      return;
    }

    const key = `${data.routerId}:${data.producerId}`;
    // The get/set below is synchronous (no await between them) so exactly one
    // request claims the setup; every other concurrent request awaits it.
    let promise = pipeInFlight.get(key);
    if (!promise) {
      promise = this.createPipe(data, router).finally(() =>
        pipeInFlight.delete(key)
      );
      pipeInFlight.set(key, promise);
    }
    await promise;
  }

  // Performs the (expensive) pipe setup against the slave. Runs OUTSIDE any DB
  // transaction/lock so we never hold a pooled connection during network I/O
  // (that used to exhaust the pool and stall the whole cluster under many
  // concurrent consumers). The pipe is fully created before `checkToPipe`
  // resolves, so any consumer that awaited it will find the producer.
  private async createPipe(
    data: { routerId: string; producerId: string },
    router: { workerId: string }
  ) {
    const producer = await this.entityManager
      .getRepository(MediaProducer)
      .findOne({ where: { id: data.producerId } });
    if (!producer) {
      throw new ServiceError(404, 'Producer not found');
    }
    const producerTransport = await this.entityManager
      .getRepository(MediaTransport)
      .findOne({
        relations: { worker: true },
        where: { id: producer.transportId },
      });
    if (!producerTransport) {
      throw new ServiceError(404, 'Producer transport not found');
    }
    const worker = await new WorkerService(this.entityManager).get({
      workerId: router.workerId,
    });

    await fetchApi({
      host: worker.apiHost,
      port: worker.apiPort,
      path: '/routers/:routerId/destination_pipe_transports',
      method: 'POST',
      data: {
        routerId: data.routerId,
        sourceHost: producerTransport.worker.apiHost,
        sourcePort: producerTransport.worker.apiPort,
        sourceRouterId: producerTransport.routerId,
        sourceProducerId: data.producerId,
      },
    });

    // Persist so a process restart skips re-piping; idempotent.
    const router2 = await this.entityManager
      .getRepository(MediaRouter)
      .findOne({ where: { id: data.routerId } });
    if (router2 && !router2.pipedProducers.includes(data.producerId)) {
      router2.pipedProducers.push(data.producerId);
      await this.entityManager.save(router2);
    }
  }

  async get(data: { routerId: string }) {
    const router = await this.entityManager.getRepository(MediaRouter).findOne({
      relations: { worker: true },
      where: { id: data.routerId },
    });
    if (router) {
      return router;
    }
    throw new ServiceError(404, 'Router not found');
  }

  async getOrCreate(data: { roomId: string }) {
    const result = await this.getForRoom(data);
    if (result) {
      return result;
    }
    return this.createForRoom(data);
  }

  // Returns an existing room router on the given worker, or creates one there.
  // Used by the balanced consumer placement so a new consumer is spread to the
  // least-loaded consumer worker instead of piling onto the first room router.
  async getOrCreateOnWorker(data: { roomId: string; workerId: string }) {
    const existing = await this.entityManager.getRepository(MediaRouter).findOne({
      where: { roomId: data.roomId, workerId: data.workerId },
    });
    if (existing) {
      return existing;
    }
    const worker = await this.createService(WorkerService).get({
      workerId: data.workerId,
    });
    const result = await fetchApi({
      host: worker.apiHost,
      port: worker.apiPort,
      path: '/routers',
      method: 'POST',
      data: { pid: worker.pid },
    });
    const mediaRouter = new MediaRouter();
    mediaRouter.id = result.id;
    mediaRouter.workerId = worker.id;
    mediaRouter.roomId = data.roomId;
    try {
      await this.entityManager.getRepository(MediaRouter).save(mediaRouter);
      return mediaRouter;
    } catch (e) {
      if (this.isUniqueViolation(e)) {
        // Another concurrent request created this room's router on this worker.
        // Discard our orphaned slave-side router and reuse the existing row.
        await fetchApi({
          host: worker.apiHost,
          port: worker.apiPort,
          path: '/routers/:routerId',
          method: 'DELETE',
          data: { routerId: result.id },
        }).catch(() => {});
        const existing = await this.entityManager
          .getRepository(MediaRouter)
          .findOne({ where: { roomId: data.roomId, workerId: data.workerId } });
        if (existing) {
          return existing;
        }
      }
      throw e;
    }
  }

  // Postgres reports a unique-constraint violation as SQLSTATE 23505. Detect it
  // so router creation can be made idempotent under concurrent requests.
  private isUniqueViolation(e: any): boolean {
    const code = e?.code ?? e?.driverError?.code;
    return (
      code === '23505' ||
      /duplicate key value violates unique constraint/.test(e?.message ?? '')
    );
  }

  async getStats() {
    const routers = await this.entityManager
      .getRepository(MediaRouter)
      .find();
    return Promise.all(
      routers.map(async (router) => {
        const [transports, producers, consumers] = await Promise.all([
          this.entityManager
            .getRepository(MediaTransport)
            .count({ where: { routerId: router.id } }),
          this.entityManager
            .getRepository(MediaTransport)
            .count({ where: { routerId: router.id, type: constants.PRODUCER } }),
          this.entityManager
            .getRepository(MediaTransport)
            .count({ where: { routerId: router.id, type: constants.CONSUMER } }),
        ]);
        return {
          id: router.id,
          workerId: router.workerId,
          roomId: router.roomId,
          transports,
          producers,
          consumers,
        };
      })
    );
  }
}
