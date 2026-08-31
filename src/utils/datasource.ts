import { DataSource } from 'typeorm';
import * as entitiesMap from '../entities/index.js';

export const entities = Object.values(entitiesMap);

let _dataSource: DataSource;

export function getDataSource() {
  if (!_dataSource) {
    _dataSource = new DataSource({
      type: 'postgres',
      url: process.env.DATABASE_URL,
      synchronize: !!process.env.DATABASE_SYNC,
      logging: !!process.env.DATABASE_LOGGING,
      // Many requests do several queries plus a network call to a slave. A small
      // pool (TypeORM default ~10) gets exhausted when transactions hold a
      // connection during that network I/O, stalling the whole cluster under
      // concurrent consumers. Size it generously for bursty load.
      poolSize: 50,
      entities,
    });
  }
  return _dataSource;
}

export function getEntityManager() {
  return getDataSource().manager;
}
