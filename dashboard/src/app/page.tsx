import type { ReactNode } from 'react';
import { Dashboard } from '@/components/Dashboard';
import { getSnapshot } from '@/lib/snapshot';

/** Operational view — always render the current state of the services, never a cached one. */
export const dynamic = 'force-dynamic';

/**
 * The first paint is server-rendered from the live services, so the page is useful before any
 * client JavaScript runs. From there the client component takes over: it subscribes to the services'
 * SSE streams for the event feed and re-reads the snapshot as events arrive.
 */
export default async function Page(): Promise<ReactNode> {
  const snapshot = await getSnapshot();
  return <Dashboard initial={snapshot} />;
}
