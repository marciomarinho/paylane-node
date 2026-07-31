import { type DynamicModule, Global, Module } from '@nestjs/common';
import { DATABASE_OPTIONS, Database, type DatabaseOptions } from './database.service';

/**
 * Registers the pool once for the whole application. `@Global` so repositories in feature modules
 * can inject `Database` without every module re-importing it — the same reason Spring Boot
 * auto-configures a single `DataSource` bean.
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
