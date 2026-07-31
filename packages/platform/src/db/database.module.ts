import { type DynamicModule, Global, Module } from '@nestjs/common';
import { DATABASE_OPTIONS, Database, type DatabaseOptions } from './database.service';

/**
 * Registers the pool once for the whole application. `@Global` so repositories in feature modules
 * can inject `Database` without every module re-importing it. One pool per process is the point:
 * a second pool would mean a second connection budget and no way to reason about the total.
 */
@Global()
@Module({})
export class DatabaseModule {
  static forRoot(options: DatabaseOptions): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [{ provide: DATABASE_OPTIONS, useValue: options }, Database],
      exports: [Database],
    };
  }
}
