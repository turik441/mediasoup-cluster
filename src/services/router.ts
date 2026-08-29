import { types } from 'mediasoup';
import { constants } from '../constants.js';
import { MediaProducer, MediaRouter, MediaTransport } from '../entities/index.js';
import { fetchApi } from '../utils/api.js';
import { BaseService, ServiceError } from './base.js';
import { WorkerService } from './worker.js';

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
      // violates foreign key constraint because room doesn't exist
      fetchApi({
        host: worker.apiHost,
        port: worker.apiPort,
        path: '/routers/:routerId',
        method: 'DELETE',
        data: { routerId: result.id },
      });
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

  checkToPipe(data: { routerId: string; producerId: string }) {
    return this.entityManager.transaction(async (entityManager) => {
      const router = await entityManager.getRepository(MediaRouter).findOne({
        lock: { mode: 'pessimistic_write' },
        where: { id: data.routerId },
      });

      if (router && !router.pipedProducers.includes(data.producerId)) {
        // Resolve the producer's actual source router (it may live on any
        // producer worker of the room, not just the room's primary router) so
        // distributed producers are still reachable from this consumer router.
        const producer = await entityManager.getRepository(MediaProducer).findOne({
          where: { id: data.producerId },
        });
        if (!producer) {
          throw new ServiceError(404, 'Producer not found');
        }
        const producerTransport = await entityManager
          .getRepository(MediaTransport)
          .findOne({
            relations: { worker: true },
            where: { id: producer.transportId },
          });
        if (!producerTransport) {
          throw new ServiceError(404, 'Producer transport not found');
        }
        const worker = await new WorkerService(entityManager).get({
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

        router.pipedProducers.push(data.producerId);
        await entityManager.save(router);
      }
    });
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
    await this.entityManager.getRepository(MediaRouter).save(mediaRouter);
    return mediaRouter;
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
