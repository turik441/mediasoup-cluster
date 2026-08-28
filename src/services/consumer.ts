import { constants } from '../constants.js';
import { MediaConsumer } from '../entities/index.js';
import { fetchApi } from '../utils/api.js';
import { BaseService, ServiceError } from './base.js';
import { RouterService } from './router.js';
import { TransportService } from './transport.js';

export class ConsumerService extends BaseService {
  async create(data: {
    transportId: string;
    producerId: string;
    rtpCapabilities: any;
  }): Promise<{
    /**
     * Consumer id
     */
    id: string;
  }> {
    const transport = await this.createService(TransportService).get({
      transportId: data.transportId,
    });
    if (transport.type === constants.CONSUMER) {
      await this.createService(RouterService).checkToPipe({
        routerId: transport.routerId,
        producerId: data.producerId,
      });

      const result = await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: '/transports/:transportId/consumer',
        method: 'POST',
        data: {
          transportId: transport.id,
          routerId: transport.routerId,
          producerId: data.producerId,
          rtpCapabilities: data.rtpCapabilities,
        },
      });

      const consumer = new MediaConsumer();
      consumer.id = result.id;
      consumer.producerId = data.producerId;
      consumer.transportId = transport.id;
      await this.entityManager.getRepository(MediaConsumer).save(consumer);
      return result;
    }
    throw new ServiceError(400, 'Invalid type transport');
  }

  async resume(data: { consumerId: string }) {
    const consumer = await this.get(data);
    const transport = await this.createService(TransportService).get({
      transportId: consumer.transportId,
    });
    if (transport.type === constants.CONSUMER) {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: '/consumers/:consumerId/resume',
        method: 'POST',
        data: { consumerId: data.consumerId },
      });
      return {};
    }
    throw new ServiceError(400, 'Invalid transport');
  }

  async pause(data: { consumerId: string }) {
    const consumer = await this.get(data);
    const transport = await this.createService(TransportService).get({
      transportId: consumer.transportId,
    });
    if (transport.type === constants.CONSUMER) {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: '/consumers/:consumerId/pause',
        method: 'POST',
        data: { consumerId: data.consumerId },
      });
      return {};
    }
    throw new ServiceError(400, 'Invalid transport');
  }

  async get(data: { consumerId: string }) {
    const consumer = await this.entityManager
      .getRepository(MediaConsumer)
      .findOne({
        where: { id: data.consumerId },
      });
    if (consumer) {
      return consumer;
    }
    throw new ServiceError(404, 'Consumer not found');
  }

  async getList({
    page = 1,
    pageSize = 50,
  }: {
    page?: number;
    pageSize?: number;
  } = {}) {
    const [items, total] = await this.entityManager
      .getRepository(MediaConsumer)
      .findAndCount({
        relations: { transport: { worker: true } },
        take: pageSize,
        skip: (page - 1) * pageSize,
        order: { createDate: 'DESC' },
      });

    const pausedMap: Record<string, boolean> = {};
    const fetched = new Set<string>();
    for (const c of items) {
      const w = c.transport?.worker;
      if (!w) continue;
      const key = `${w.apiHost}:${w.apiPort}`;
      if (fetched.has(key)) continue;
      fetched.add(key);
      try {
        const list: Array<{ id: string; paused: boolean }> = await fetchApi({
          host: w.apiHost,
          port: w.apiPort,
          path: '/consumers',
          method: 'GET',
          data: {},
        });
        list.forEach((x) => {
          pausedMap[x.id] = x.paused;
        });
      } catch {}
    }

    return {
      items: items.map((c) => ({
        id: c.id,
        producerId: c.producerId,
        transportId: c.transportId,
        roomId: c.transport?.roomId,
        paused: pausedMap[c.id] ?? false,
        createDate: c.createDate,
      })),
      pagination: { page, pageSize, total },
    };
  }

  async close(data: { consumerId: string }) {
    const consumer = await this.get(data);
    const transport = await this.createService(TransportService).get({
      transportId: consumer.transportId,
    });
    try {
      await fetchApi({
        host: transport.worker.apiHost,
        port: transport.worker.apiPort,
        path: '/consumers/:consumerId',
        method: 'DELETE',
        data: { consumerId: data.consumerId },
      });
    } catch {}
    await this.entityManager
      .getRepository(MediaConsumer)
      .delete({ id: data.consumerId });
    return {};
  }

  async closeAll() {
    const consumers = await this.entityManager
      .getRepository(MediaConsumer)
      .find();
    await Promise.all(
      consumers.map(async (c) => {
        try {
          const transport = await this.createService(TransportService).get({
            transportId: c.transportId,
          });
          await fetchApi({
            host: transport.worker.apiHost,
            port: transport.worker.apiPort,
            path: '/consumers/:consumerId',
            method: 'DELETE',
            data: { consumerId: c.id },
          });
        } catch {}
      })
    );
    await this.entityManager.getRepository(MediaConsumer).clear();
    return {};
  }
}
