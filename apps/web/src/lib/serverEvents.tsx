import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useMe } from '@/auth/auth';
import { sessionProof } from '@/lib/api';

type Actor = { id: string; name: string } | null;

/** Events of the signed-in user, pushed by the server (see apps/server/src/events/hub.ts). */
export type ServerEvent =
  | { type: 'project-added'; projectId: string; projectName: string; by: Actor }
  | { type: 'project-updated'; projectId: string; reason: 'meta' | 'members' | 'content' }
  | { type: 'project-removed'; projectId: string; projectName: string; by: Actor; deleted: boolean };

const TYPES: ServerEvent['type'][] = ['project-added', 'project-updated', 'project-removed'];
/** A tab in the background closes its stream after this long. */
const HIDDEN_CLOSE_MS = 30_000;

/**
 * Keeps the project list (and open project pages) current while the user is
 * signed in: listens to the server's event stream (Server-Sent Events) and
 * refreshes the affected queries; tells the user when somebody else shared or
 * unshared a project with them.
 */
export function ServerEvents() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const userId = me?.id;
  // navigate changes with every route change; the stream must not reconnect then
  const latest = useRef({ t, navigate });
  latest.current = { t, navigate };

  useEffect(() => {
    if (!userId || typeof EventSource === 'undefined') return;
    const refreshList = () => void qc.invalidateQueries({ queryKey: ['projects'] });
    /** After a gap in the stream: everything an event could have changed. */
    const catchUp = () => {
      refreshList();
      void qc.invalidateQueries({ queryKey: ['project'] });
      void qc.invalidateQueries({ queryKey: ['members'] });
    };
    const handle = (e: ServerEvent) => {
      const { t, navigate } = latest.current;
      refreshList();
      const byOther = 'by' in e && e.by && e.by.id !== userId ? e.by : null;
      switch (e.type) {
        case 'project-added':
          if (byOther) {
            toast.info(t('events.shared', { by: byOther.name, name: e.projectName }), {
              action: { label: t('events.open'), onClick: () => navigate(`/p/${e.projectId}`) },
            });
          }
          break;
        case 'project-updated':
          // the model itself syncs through the collaboration connection
          if (e.reason !== 'content') {
            void qc.invalidateQueries({ queryKey: ['project', e.projectId] });
            void qc.invalidateQueries({ queryKey: ['members', e.projectId] });
          }
          break;
        case 'project-removed':
          void qc.invalidateQueries({ queryKey: ['project', e.projectId] });
          if (byOther) toast.warning(t(e.deleted ? 'events.deleted' : 'events.unshared', { by: byOther.name, name: e.projectName }));
          break;
      }
    };
    let source: EventSource | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      // EventSource cannot send headers: the session proof goes into the URL
      const es = new EventSource(`/api/events?csrf=${encodeURIComponent(sessionProof())}`);
      let lost = false;
      for (const type of TYPES) {
        es.addEventListener(type, (m) => {
          try {
            handle(JSON.parse((m as MessageEvent<string>).data) as ServerEvent);
          } catch {
            /* ignore malformed events */
          }
        });
      }
      // the browser reconnects by itself; catch up on what happened in between
      es.onerror = () => {
        lost = true;
      };
      es.onopen = () => {
        if (lost) catchUp();
        lost = false;
      };
      source = es;
    };
    const close = () => {
      source?.close();
      source = null;
    };
    // Each stream holds one of the browser's few HTTP/1.1 connections to the server,
    // so tabs in the background let go of theirs and catch up when shown again.
    const onVisibility = () => {
      clearTimeout(hideTimer);
      if (document.visibilityState === 'hidden') {
        hideTimer = setTimeout(close, HIDDEN_CLOSE_MS);
      } else if (!source) {
        open();
        catchUp();
      }
    };
    if (document.visibilityState !== 'hidden') open();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(hideTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      close();
    };
  }, [userId, qc]);

  return null;
}
