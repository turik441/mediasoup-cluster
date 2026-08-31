import net from 'net';
import dns from 'dns/promises';
import { types } from 'mediasoup';
import { mediasoupRouterManager } from './router.js';
import { fetchApi } from '../../utils/api.js';
import { ServiceError } from '../base.js';

class MediasoupPipeTransportManager {
  static transports = new Map<string, types.PipeTransport>();
  // routerId -> set of producerIds already piped onto that router (in-process).
  // Lets createDestination be idempotent: re-piping an already-piped producer
  // (e.g. after a master-side DB `pipedProducers` record was lost/cleared) must
  // not call transport.produce() again with the same id, which mediasoup
  // rejects with "Channel request handler with ID <producerId> already exists".
  static pipedProducers = new Map<string, Set<string>>();

  // Address other nodes must use to reach THIS node (the advertised/host
  // address). Must NOT be the loopback bind IP when this node is containerized
  // or on a different host — otherwise peers will try to connect to their own
  // loopback. Falls back to LISTEN_HOST for backwards compatibility.
  // mediasoup's pipe connect() requires a numeric IP, so resolve hostnames.
  static resolvedAdvertisedIp: string | null = null;
  static async getAdvertisedIp(): Promise<string> {
    const raw =
      process.env.ADVERTISE_HOST || process.env.LISTEN_HOST || '127.0.0.1';
    if (net.isIP(raw)) {
      return raw;
    }
    if (!MediasoupPipeTransportManager.resolvedAdvertisedIp) {
      const result = await dns.lookup(raw);
      MediasoupPipeTransportManager.resolvedAdvertisedIp = result.address;
    }
    return MediasoupPipeTransportManager.resolvedAdvertisedIp;
  }

  async create(data: { routerId: string }) {
    const router = mediasoupRouterManager.get(data.routerId);
    const transport = await router.createPipeTransport({
      listenIp: process.env.LISTEN_HOST || '127.0.0.1',
      enableSctp: true,
    });
    MediasoupPipeTransportManager.transports.set(transport.id, transport);
    return transport;
  }

  async createDestination(data: {
    routerId: string;
    sourceHost: string;
    sourcePort: string;
    sourceRouterId: string;
    sourceProducerId: string;
  }) {
    // Idempotent: if this producer is already piped onto the router, reuse it
    // instead of producing the same id again (which mediasoup rejects).
    const done = MediasoupPipeTransportManager.pipedProducers.get(
      data.routerId
    );
    if (done && done.has(data.sourceProducerId)) {
      return { id: data.sourceProducerId };
    }

    const transport = await this.create(data);
    const sourceResult = await fetchApi({
      host: data.sourceHost,
      port: data.sourcePort,
      path: '/routers/:routerId/source_pipe_transports',
      method: 'POST',
      data: {
        routerId: data.sourceRouterId,
        destinationIp: await MediasoupPipeTransportManager.getAdvertisedIp(),
        destinationPort: transport.tuple.localPort,
        destinationSrtpParameters: transport.srtpParameters,
      },
    });
    await transport.connect({
      ip: sourceResult.sourceIp,
      port: sourceResult.sourcePort,
      srtpParameters: sourceResult.sourceSrtpParameters,
    });
    const consumerResult = await fetchApi({
      host: data.sourceHost,
      port: data.sourcePort,
      path: '/pipe_transports/:transportId/consume',
      method: 'POST',
      data: {
        transportId: sourceResult.id,
        producerId: data.sourceProducerId,
      },
    });
    let pipeDataProducerId = data.sourceProducerId;
    try {
      const pipeDataProducer = await transport.produce({
        id: data.sourceProducerId,
        kind: consumerResult.kind,
        rtpParameters: consumerResult.rtpParameters,
        paused: consumerResult.producerPaused,
      });
      pipeDataProducerId = pipeDataProducer.id;
    } catch (err: any) {
      // Backstop for the race where the producer already exists on the router:
      // treat it as success rather than crashing the request.
      if (!String(err?.message ?? '').includes('already exists')) {
        throw err;
      }
    }
    let set = MediasoupPipeTransportManager.pipedProducers.get(data.routerId);
    if (!set) {
      set = new Set();
      MediasoupPipeTransportManager.pipedProducers.set(data.routerId, set);
    }
    set.add(data.sourceProducerId);
    return { id: pipeDataProducerId };
  }

  async createSource(data: {
    routerId: string;
    destinationIp: string;
    destinationPort: number;
    destinationSrtpParameters: types.SrtpParameters;
  }) {
    const transport = await this.create(data);
    await transport.connect({
      ip: data.destinationIp,
      port: data.destinationPort,
      srtpParameters: data.destinationSrtpParameters,
    });
    return {
      id: transport.id,
      sourceIp: await MediasoupPipeTransportManager.getAdvertisedIp(),
      sourcePort: transport.tuple.localPort,
      sourceSrtpParameters: transport.srtpParameters,
    };
  }

  async consume(data: { transportId: string; producerId: string }) {
    const transport = this.get(data);
    const pipeConsumer = await transport.consume({
      producerId: data.producerId,
    });
    return {
      kind: pipeConsumer.kind,
      rtpParameters: pipeConsumer.rtpParameters,
      paused: pipeConsumer.producerPaused,
    };
  }

  get(data: { transportId: string }) {
    const transport = MediasoupPipeTransportManager.transports.get(
      data.transportId
    );
    if (transport) {
      return transport;
    }
    throw new ServiceError(404, 'Transport not found');
  }
}

export const mediasoupPipeTransportManager =
  new MediasoupPipeTransportManager();
