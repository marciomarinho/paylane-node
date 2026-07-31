import { NextResponse } from 'next/server';
import { getSnapshot } from '@/lib/snapshot';

export const dynamic = 'force-dynamic';

/**
 * The snapshot the client re-reads after events arrive.
 *
 * Proxied through the app rather than called from the browser so the service URLs stay server-side:
 * no CORS configuration on three services, and no requirement that a browser can reach them
 * directly. In Docker the browser only ever needs port 3000.
 */
export async function GET(): Promise<NextResponse> {
  const snapshot = await getSnapshot();
  return NextResponse.json(snapshot, {
    headers: { 'Cache-Control': 'no-store' },
  });
}
