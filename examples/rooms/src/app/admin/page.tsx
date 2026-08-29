'use client';

import { useCallback, useEffect, useState } from 'react';
import { fetchApi } from '../../services';

type WorkerStat = {
  id: string;
  for: string;
  apiHost: string;
  apiPort: number;
  pid: number;
  maxTransport: number;
  transportCount: number;
  errorCount: number;
  rooms: number;
  routers: number;
  transports: number;
  producers: number;
  consumers: number;
  resourceUsage?: {
    ru_utime?: number;
    ru_stime?: number;
    ru_maxrss?: number;
    ru_majflt?: number;
    [key: string]: any;
  };
};

type RouterStat = {
  id: string;
  workerId: string;
  roomId: string;
  transports: number;
  producers: number;
  consumers: number;
};

type RoomItem = {
  id: string;
  routerId: string;
  createDate?: string;
  metadata?: any;
};

type ProducerItem = {
  id: string;
  kind: string;
  transportId: string;
  roomId?: string;
  paused?: boolean;
  createDate?: string;
};

type ConsumerItem = {
  id: string;
  producerId: string;
  transportId: string;
  roomId?: string;
  paused?: boolean;
  createDate?: string;
};

const fmtDate = (d?: string) => (d ? new Date(d).toLocaleString() : '-');
const trunc = (s?: string) => (s ? s.slice(0, 8) : '-');

const btn =
  'px-2 py-1 text-xs font-semibold rounded border shadow-sm disabled:opacity-40';

export default function AdminPage() {
  const [workers, setWorkers] = useState<WorkerStat[]>([]);
  const [routers, setRouters] = useState<RouterStat[]>([]);
  const [rooms, setRooms] = useState<RoomItem[]>([]);
  const [producers, setProducers] = useState<ProducerItem[]>([]);
  const [consumers, setConsumers] = useState<ConsumerItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [auto, setAuto] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const [w, rs, r, p, c] = await Promise.all([
        fetchApi({ path: '/api/workers', method: 'GET' }),
        fetchApi({ path: '/api/routers/stats', method: 'GET' }),
        fetchApi({ path: '/api/rooms', method: 'GET' }),
        fetchApi({ path: '/api/producers', method: 'GET' }),
        fetchApi({ path: '/api/consumers', method: 'GET' }),
      ]);
      setWorkers(w.items || []);
      setRouters(rs || []);
      setRooms(r.items || []);
      setProducers(p.items || []);
      setConsumers(c.items || []);
    } catch (e: any) {
      setError(JSON.stringify(e?.message || e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!auto) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [auto, load]);

  const act = async (fn: () => Promise<any>, confirmMsg?: string) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    try {
      await fn();
    } catch (e: any) {
      setError(JSON.stringify(e?.message || e));
      return;
    }
    await load();
  };

  const deleteRoom = (id: string) =>
    act(
      () => fetchApi({ path: `/api/rooms/${id}`, method: 'DELETE' }),
      'Delete room?'
    );
  const deleteAllRooms = () =>
    act(
      () => fetchApi({ path: '/api/rooms', method: 'DELETE' }),
      'Delete ALL rooms?'
    );

  const pauseProducer = (id: string) =>
    act(() => fetchApi({ path: `/api/producers/${id}/pause`, method: 'POST' }));
  const resumeProducer = (id: string) =>
    act(() => fetchApi({ path: `/api/producers/${id}/resume`, method: 'POST' }));
  const deleteProducer = (id: string) =>
    act(() => fetchApi({ path: `/api/producers/${id}`, method: 'DELETE' }));
  const deleteAllProducers = () =>
    act(
      () => fetchApi({ path: '/api/producers', method: 'DELETE' }),
      'Delete ALL producers?'
    );

  const pauseConsumer = (id: string) =>
    act(() => fetchApi({ path: `/api/consumers/${id}/pause`, method: 'POST' }));
  const resumeConsumer = (id: string) =>
    act(() => fetchApi({ path: `/api/consumers/${id}/resume`, method: 'POST' }));
  const deleteConsumer = (id: string) =>
    act(() => fetchApi({ path: `/api/consumers/${id}`, method: 'DELETE' }));
  const deleteAllConsumers = () =>
    act(
      () => fetchApi({ path: '/api/consumers', method: 'DELETE' }),
      'Delete ALL consumers?'
    );

  return (
    <div className="p-8 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Cluster Admin</h1>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
            />
            Auto-refresh (3s)
          </label>
          <button
            type="button"
            className={`${btn} bg-white text-slate-700 border-blue-500`}
            onClick={load}
            disabled={loading}
          >
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <a
            href="/"
            className={`${btn} bg-white text-slate-700 border-slate-400`}
          >
            ← Back
          </a>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded bg-red-100 text-red-700 border border-red-400 text-sm">
          {error}
        </div>
      )}

      <section className="mb-10">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xl font-semibold">Rooms ({rooms.length})</h2>
          <button
            type="button"
            className={`${btn} bg-white text-slate-700 border-red-500`}
            onClick={deleteAllRooms}
            disabled={rooms.length === 0}
          >
            Delete all
          </button>
        </div>
        <div className="overflow-x-auto border rounded">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-2 text-left">ID</th>
                <th className="p-2 text-left">Router</th>
                <th className="p-2 text-left">Created</th>
                <th className="p-2 text-left">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rooms.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{trunc(r.id)}</td>
                  <td className="p-2 font-mono">{trunc(r.routerId)}</td>
                  <td className="p-2">{fmtDate(r.createDate)}</td>
                  <td className="p-2">
                    <button
                      type="button"
                      className={`${btn} bg-white text-slate-700 border-red-500`}
                      onClick={() => deleteRoom(r.id)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {rooms.length === 0 && (
                <tr>
                  <td colSpan={4} className="p-2 text-center text-slate-400">
                    No rooms
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-10">
        <h2 className="text-xl font-semibold mb-3">Workers / Nodes</h2>
        <div className="overflow-x-auto border rounded">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-2 text-left">Role</th>
                <th className="p-2 text-left">API</th>
                <th className="p-2 text-left">PID</th>
                <th className="p-2 text-left">Transports</th>
                <th className="p-2 text-left">Rooms</th>
                <th className="p-2 text-left">Routers</th>
                <th className="p-2 text-left">Media transports</th>
                <th className="p-2 text-left">Producers</th>
                <th className="p-2 text-left">Consumers</th>
                <th className="p-2 text-left">Errors</th>
                <th className="p-2 text-left">RSS (MB)</th>
                <th className="p-2 text-left">CPU (s)</th>
              </tr>
            </thead>
            <tbody>
              {workers.map((w) => (
                <tr key={w.id} className="border-t">
                  <td className="p-2">{w.for}</td>
                  <td className="p-2">
                    {w.apiHost}:{w.apiPort}
                  </td>
                  <td className="p-2">{w.pid}</td>
                  <td className="p-2">
                    {w.transportCount} / {w.maxTransport}
                  </td>
                  <td className="p-2">{w.rooms}</td>
                  <td className="p-2">{w.routers}</td>
                  <td className="p-2">{w.transports}</td>
                  <td className="p-2">{w.producers}</td>
                  <td className="p-2">{w.consumers}</td>
                  <td className="p-2">{w.errorCount}</td>
                  <td className="p-2">
                    {w.resourceUsage?.ru_maxrss
                      ? (w.resourceUsage.ru_maxrss / 1024).toFixed(1)
                      : '-'}
                  </td>
                  <td className="p-2">
                    {(((w.resourceUsage?.ru_utime ?? 0) +
                      (w.resourceUsage?.ru_stime ?? 0)) /
                      1000).toFixed(1)}
                  </td>
                </tr>
              ))}
              {workers.length === 0 && (
                <tr>
                  <td colSpan={12} className="p-2 text-center text-slate-400">
                    No workers
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-10">
        <h2 className="text-xl font-semibold mb-3">
          Routers ({routers.length})
        </h2>
        <div className="overflow-x-auto border rounded">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-2 text-left">ID</th>
                <th className="p-2 text-left">Worker</th>
                <th className="p-2 text-left">Room</th>
                <th className="p-2 text-left">Transports</th>
                <th className="p-2 text-left">Producers</th>
                <th className="p-2 text-left">Consumers</th>
              </tr>
            </thead>
            <tbody>
              {routers.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{trunc(r.id)}</td>
                  <td className="p-2 font-mono">{trunc(r.workerId)}</td>
                  <td className="p-2 font-mono">{trunc(r.roomId)}</td>
                  <td className="p-2">{r.transports}</td>
                  <td className="p-2">{r.producers}</td>
                  <td className="p-2">{r.consumers}</td>
                </tr>
              ))}
              {routers.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-2 text-center text-slate-400">
                    No routers
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-10">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xl font-semibold">
            Producers ({producers.length})
          </h2>
          <button
            type="button"
            className={`${btn} bg-white text-slate-700 border-red-500`}
            onClick={deleteAllProducers}
            disabled={producers.length === 0}
          >
            Delete all
          </button>
        </div>
        <div className="overflow-x-auto border rounded">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-2 text-left">ID</th>
                <th className="p-2 text-left">Kind</th>
                <th className="p-2 text-left">Room</th>
                <th className="p-2 text-left">Transport</th>
                <th className="p-2 text-left">Created</th>
                <th className="p-2 text-left">Actions</th>
              </tr>
            </thead>
            <tbody>
              {producers.map((p) => (
                <tr key={p.id} className="border-t">
                  <td className="p-2 font-mono">{trunc(p.id)}</td>
                  <td className="p-2">
                    {p.kind}
                    {p.paused && (
                      <span className="ml-1 text-xs text-amber-600">
                        (paused)
                      </span>
                    )}
                  </td>
                  <td className="p-2 font-mono">{trunc(p.roomId)}</td>
                  <td className="p-2 font-mono">{trunc(p.transportId)}</td>
                  <td className="p-2">{fmtDate(p.createDate)}</td>
                  <td className="p-2 flex gap-2">
                    {p.paused ? (
                      <button
                        type="button"
                        className={`${btn} bg-white text-slate-700 border-green-500`}
                        onClick={() => resumeProducer(p.id)}
                      >
                        Resume
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`${btn} bg-white text-slate-700 border-yellow-500`}
                        onClick={() => pauseProducer(p.id)}
                      >
                        Pause
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${btn} bg-white text-slate-700 border-red-500`}
                      onClick={() => deleteProducer(p.id)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {producers.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-2 text-center text-slate-400">
                    No producers
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xl font-semibold">
            Consumers / Subscribers ({consumers.length})
          </h2>
          <button
            type="button"
            className={`${btn} bg-white text-slate-700 border-red-500`}
            onClick={deleteAllConsumers}
            disabled={consumers.length === 0}
          >
            Delete all
          </button>
        </div>
        <div className="overflow-x-auto border rounded">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-2 text-left">ID</th>
                <th className="p-2 text-left">Producer</th>
                <th className="p-2 text-left">Room</th>
                <th className="p-2 text-left">Transport</th>
                <th className="p-2 text-left">Created</th>
                <th className="p-2 text-left">Actions</th>
              </tr>
            </thead>
            <tbody>
              {consumers.map((c) => (
                <tr key={c.id} className="border-t">
                  <td className="p-2 font-mono">{trunc(c.id)}</td>
                  <td className="p-2 font-mono">
                    {trunc(c.producerId)}
                    {c.paused && (
                      <span className="ml-1 text-xs text-amber-600">
                        (paused)
                      </span>
                    )}
                  </td>
                  <td className="p-2 font-mono">{trunc(c.roomId)}</td>
                  <td className="p-2 font-mono">{trunc(c.transportId)}</td>
                  <td className="p-2">{fmtDate(c.createDate)}</td>
                  <td className="p-2 flex gap-2">
                    {c.paused ? (
                      <button
                        type="button"
                        className={`${btn} bg-white text-slate-700 border-green-500`}
                        onClick={() => resumeConsumer(c.id)}
                      >
                        Resume
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={`${btn} bg-white text-slate-700 border-yellow-500`}
                        onClick={() => pauseConsumer(c.id)}
                      >
                        Pause
                      </button>
                    )}
                    <button
                      type="button"
                      className={`${btn} bg-white text-slate-700 border-red-500`}
                      onClick={() => deleteConsumer(c.id)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
              {consumers.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-2 text-center text-slate-400">
                    No consumers
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
