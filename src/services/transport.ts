import { types } from 'mediasoup';

import { constants } from '../constants.js';
import { MediaTransport, MediaWorker } from '../entities/index.js';
import { fetchApi } from '../utils/api.js';
import { BaseService, ServiceError } from './base.js';
import { RoomService } from './room.js';
import { RouterService } from './router.js';

export class TransportService extends BaseService {
  async createProducer(data: {
    roomId: string;
    userId?: string;
    metadata?: any;
  }): Promise<{
    id: string;
    iceParameters: types.IceParameters;
    iceCandidates: types.IceCandidate[];
    dtlsParameters: types.DtlsParameters;
  }> {
    // Spread producers across the room's producer routers on the LEAST-LOADED
    // producer worker, instead of piling every producer of a room onto the
    // room's primary producer worker. A transport slot is reserved atomically
    // so SLAVE_MAX_TRANSPORT_PER_WORKER is never exceeded.
    const room = await this.createService(RoomService).get({
      roomId: data.roomId,
    });
    const worker = await this.claimSlot(constants.PRODUCER);
    if (!worker) {
      throw new ServiceError(
        409,
        'No available producer worker: all producer workers reached SLAVE_MAX_TRANSPORT_PER_WORKER'
      );
    }
    try {
      const router = await this.createService(RouterService).getOrCreateOnWorker({
        roomId: room.id,
        workerId: worker.id,
      });
      const result = await fetchApi({
        host: worker.apiHost,
        port: worker.apiPort,
        path: '/routers/:routerId/producer_transports',
        method: 'POST',
        data: { routerId: router.id },
      });
      const mediaTransport = new MediaTransport();
      mediaTransport.id = result.id;
      mediaTransport.routerId = router.id;
      mediaTransport.workerId = worker.id;
      mediaTransport.type = constants.PRODUCER;
      mediaTransport.roomId = room.id;
      mediaTransport.userId = data.userId;

      await this.entityManager.getRepository(MediaTransport).save(mediaTransport);
      return result;
    } catch (e) {
      await this.entityManager
        .getRepository(MediaWorker)
        .decrement({ id: worker.id }, 'transportCount', 1);
      throw e;
    }
  }

  async createConsumer(data: { routerId: string; userId?: string }): Promise<{
    id: string;
    iceParameters: types.IceParameters;
    iceCandidates: types.IceCandidate[];
    dtlsParameters: types.DtlsParameters;
  }> {
    // Place the consumer on the least-loaded consumer WORKER of the cluster
    // (reusing an existing room router on that worker, or creating one). This
    // spreads consumers evenly across workers instead of filling one worker to
    // its cap before spilling to the next. A transport slot is reserved
    // atomically so SLAVE_MAX_TRANSPORT_PER_WORKER is never exceeded, even
    // under concurrent requests.
    const requested = await this.createService(RouterService).get({
      routerId: data.routerId,
    });
    const roomId = requested.roomId;

    const worker = await this.claimSlot(constants.CONSUMER);
    if (!worker) {
      throw new ServiceError(
        409,
        'No available consumer worker: all consumer workers reached SLAVE_MAX_TRANSPORT_PER_WORKER'
      );
    }

    try {
      const router = await this.createService(RouterService).getOrCreateOnWorker({
        roomId,
        workerId: worker.id,
      });
      const result = await fetchApi({
        host: worker.apiHost,
        port: worker.apiPort,
        path: '/routers/:routerId/consumer_transports',
        method: 'POST',
        data: { routerId: router.id },
      });
      const mediaTransport = new MediaTransport();
      mediaTransport.id = result.id;
      mediaTransport.routerId = router.id;
      mediaTransport.workerId = worker.id;
      mediaTransport.type = constants.CONSUMER;
      mediaTransport.roomId = roomId;
      mediaTransport.userId = data.userId;

      await this.entityManager.getRepository(MediaTransport).save(mediaTransport);
      return result;
    } catch (e) {
      // Roll back the reserved slot so capacity is not lost on failure.
      await this.entityManager
        .getRepository(MediaWorker)
        .decrement({ id: worker.id }, 'transportCount', 1);
      throw e;
    }
  }

  // Atomically reserve a transport slot on the least-loaded worker of the given
  // type (producer/consumer). The reservation is a conditional UPDATE
  // (transportCount + 1 WHERE transportCount < maxTransport) so two concurrent
  // requests can never push a worker past its cap. Returns the worker, or null
  // if every worker of that type is full.
  private async claimSlot(forType: string): Promise<MediaWorker | null> {
    for (let attempt = 0; attempt < 12; attempt++) {
      const worker = await this.entityManager
        .createQueryBuilder()
        .select('worker')
        .from(MediaWorker, 'worker')
        .where('worker.for = :for', { for: forType })
        .andWhere('worker.transportCount < worker.maxTransport')
        .orderBy('worker.transportCount', 'ASC')
        .addOrderBy('worker.id', 'ASC')
        .getOne();
      if (!worker) {
        return null;
      }
      const res = await this.entityManager
        .createQueryBuilder()
        .update(MediaWorker)
        .set({ transportCount: () => 'transportCount + 1' })
        .where('id = :id AND transportCount < :max', {
          id: worker.id,
          max: worker.maxTransport,
        })
        .execute();
      if (res.affected === 1) {
        return worker;
      }
      // This worker just filled concurrently; retry with the next least-loaded.
    }
    return null;
  }

  // create consumer same host with producer
  async createSameHostConsumer(data: {
    roomId: string;
    userId?: string;
    metadata?: any;
  }): Promise<{
    id: string;
    iceParameters: types.IceParameters;
    iceCandidates: types.IceCandidate[];
    dtlsParameters: types.DtlsParameters;
  }> {
    const room = await this.createService(RoomService).get({
      roomId: data.roomId,
    });
    const result = await fetchApi({
      host: room.worker.apiHost,
      port: room.worker.apiPort,
      path: '/routers/:routerId/consumer_transports',
      method: 'POST',
      data: { routerId: room.routerId },
    });
    const mediaTransport = new MediaTransport();
    mediaTransport.id = result.id;
    mediaTransport.routerId = room.routerId;
    mediaTransport.workerId = room.worker.id;
    mediaTransport.type = constants.CONSUMER;
    mediaTransport.roomId = room.id;
    mediaTransport.userId = data.userId;

    await this.entityManager.getRepository(MediaTransport).save(mediaTransport);
    this.entityManager
      .getRepository(MediaWorker)
      .increment({ id: room.workerId }, 'transportCount', 1);
    return result;
  }

  async connectProducer(data: { transportId: string; dtlsParameters: any }) {
    const transport = await this.get({ transportId: data.transportId });
    if (transport.type === constants.PRODUCER) {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: `/producer_transports/:transportId/connect`,
        method: 'POST',
        data: {
          transportId: transport.id,
          dtlsParameters: data.dtlsParameters,
        },
      });
      return {};
    }
    throw new ServiceError(400, 'Invalid type transport');
  }

  async connectConsumer(data: { transportId: string; dtlsParameters: any }) {
    const transport = await this.get({ transportId: data.transportId });
    if (transport.type === constants.CONSUMER) {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: `/consumer_transports/:transportId/connect`,
        method: 'POST',
        data: {
          transportId: transport.id,
          dtlsParameters: data.dtlsParameters,
        },
      });
      return {};
    }
    throw new ServiceError(400, 'Invalid type transport');
  }

  async get(data: { transportId: string }) {
    const transport = await this.entityManager
      .getRepository(MediaTransport)
      .findOne({
        relations: { worker: true },
        where: { id: data.transportId },
      });
    if (transport) {
      return transport;
    }
    throw new ServiceError(404, 'Transport not found');
  }

  async close(data: { transportId: string }) {
    const transport = await this.get(data);
    await this.closeTransport(transport);
    return {};
  }

  async closeTransport(transport: MediaTransport) {
    try {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path:
          transport.type === constants.CONSUMER
            ? `/consumer_transports/:transportId`
            : `/producer_transports/:transportId`,
        method: 'DELETE',
        data: { transportId: transport.id },
      });
    } catch {}
    await this.entityManager
      .getRepository(MediaTransport)
      .delete({ id: transport.id });
    await this.entityManager
      .getRepository(MediaWorker)
      .decrement({ id: transport.workerId }, 'transportCount', 1);
  }

  async getProducers(data: { roomId: string }): Promise<{
    items: Array<{
      id: string;
      userId: string;
      producers: Array<{ id: string; kind: string }>;
    }>;
  }> {
    const items = (await this.entityManager.getRepository(MediaTransport).find({
      relations: { producers: true },
      select: ['id', 'producers', 'userId'],
      where: {
        roomId: data.roomId,
        type: constants.PRODUCER,
      },
    })) as any;
    return { items };
  }
}
