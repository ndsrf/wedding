'use client';

import { usePathname, useParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { NupciBot } from './NupciBot';

/**
 * UniversalNupciBot
 * 
 * A wrapper around NupciBot that automatically detects the context (admin vs planner)
 * and wedding ID from the URL or session. This allows us to place the bot in a
 * single top-level layout while maintaining context-awareness.
 */
export function UniversalNupciBot() {
  const pathname = usePathname();
  const params = useParams();
  const { data: session } = useSession();
  
  // 1. Determine variant based on pathname or user role
  const isPlannerPath = pathname?.startsWith('/planner');
  const isAdminPath = pathname?.startsWith('/admin');
  const isRSVPPath = pathname?.startsWith('/rsvp');
  const userRole = session?.user?.role;
  
  // If we are on the RSVP page, don't show the bot
  if (isRSVPPath) {
    return null;
  }
  
  // If not in a dashboard and not logged in, don't show the bot
  if (!isPlannerPath && !isAdminPath && !userRole) {
    return null;
  }
  
  // Determine variant: prefer pathname detection, fallback to role
  const variant = isPlannerPath || userRole === 'planner' ? 'planner' : 'admin';
  
  // 2. Determine wedding ID
  // For planners, it is the [id] param, but only under /planner/weddings: other
  // routes use [id] for other things and the chat API rejects unknown weddings
  // For admins, it might be in the session
  const isPlannerWeddingPath = pathname?.startsWith('/planner/weddings/');
  const weddingId =
    (isPlannerWeddingPath ? (params?.id as string | undefined) : undefined) || session?.user?.wedding_id;
  
  // 3. Determine API endpoint and storage key
  const apiEndpoint = variant === 'planner'
    ? '/api/planner/nupcibot/chat' 
    : '/api/admin/nupcibot/chat';
    
  // A planner gets one chat per wedding, so that a change proposed for one can
  // never be approved while looking at another.
  const plannerStorageKey =
    isPlannerWeddingPath && weddingId ? `nupcibot_planner_state_${weddingId}` : 'nupcibot_planner_state';
  const storageKey = variant === 'planner' ? plannerStorageKey : 'nupcibot_admin_state';

  return (
    <NupciBot
      // Remounted on change: nothing in memory carries over to the next wedding.
      key={storageKey}
      variant={variant}
      apiEndpoint={apiEndpoint}
      storageKey={storageKey}
      weddingId={weddingId}
    />
  );
}
