'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { ConversationContext } from '@pocketloop/shared';
import { StudentAssistant } from './StudentAssistant';
import type { RobotState } from './RobotMascot';
import { RobotLauncher } from './RobotLauncher';
import { ASK_ASSISTANT_EVENT } from './AssistantPageContext';
import { useRobotStore } from '@/lib/robot-store';

export const OPEN_POCKETLOOP_ASSISTANT_EVENT = 'pocketloop:open-assistant';

const ADD_LABEL = /^(\+\s*)?add(\s*\+)?$|^add to /i;

/** One persistent assistant instance shared by the docked robot and the chat screen. */
export function GlobalAssistant() {
  const pathname = usePathname() ?? '/';
  const router = useRouter();
  const assistantRoute = pathname === '/assistant';
  const currentSection: NonNullable<ConversationContext['currentSection']> =
    pathname.startsWith('/pool') ? 'LIVE_POOL'
      : pathname.startsWith('/drop') ? 'GATE_DROP'
        : pathname.startsWith('/wallet') || pathname.startsWith('/plan') ? 'POCKET'
          : pathname.startsWith('/crew') ? 'DINEOUT'
            : 'SWIGGY';
  const [open, setOpen] = useState(false);
  const expanded = open || assistantRoute;
  const [robot, setRobot] = useState<RobotState>('idle');
  const [inputFocus, setInputFocus] = useState(false);
  const robotState: RobotState = robot === 'idle' && inputFocus ? 'listening' : robot;

  useEffect(() => {
    useRobotStore.getState().triggerWalk();
  }, [pathname]);

  // Clap in place when any "Add" button is pressed.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest?.('button');
      if (!button || button.disabled) return;
      const aria = button.getAttribute('aria-label') ?? '';
      const label = (aria || button.textContent || '').trim();
      if (!ADD_LABEL.test(label) && !/^add /i.test(aria)) return;
      useRobotStore.getState().triggerClap();
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  useEffect(() => {
    const onFocus = () => setInputFocus(!!document.activeElement?.closest('[data-assistant] textarea'));
    const later = () => setTimeout(onFocus, 0);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', later);
    };
  }, []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_POCKETLOOP_ASSISTANT_EVENT, onOpen);
    window.addEventListener(ASK_ASSISTANT_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_POCKETLOOP_ASSISTANT_EVENT, onOpen);
      window.removeEventListener(ASK_ASSISTANT_EVENT, onOpen);
    };
  }, []);

  const close = () => {
    setOpen(false);
    if (assistantRoute) router.push('/');
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open PocketLoop AI"
        aria-expanded={expanded}
        className={`${expanded ? 'invisible' : ''} absolute bottom-[calc(var(--bottom-nav-h)+var(--safe-bottom)+4px)] right-[calc(.25rem+var(--safe-right))] z-robot h-[140px] w-[110px]`}
      >
        <RobotLauncher state={robotState} paused={expanded} />
      </button>

      <div
        data-assistant
        role={expanded ? 'dialog' : undefined}
        aria-modal={expanded ? true : undefined}
        aria-label="PocketLoop AI assistant"
        className={`absolute inset-0 z-sheet min-h-0 flex-col bg-white ${expanded ? 'flex' : 'hidden'}`}
      >
        <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border-default)] px-3 pb-2 pt-[calc(.5rem+var(--safe-top))]">
          <span className="relative block h-16 w-14 shrink-0">
            {expanded && <RobotLauncher state={robotState} paused={false} />}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-extrabold">PocketLoop AI</h1>
            <p role="status" className="text-xs text-[var(--text-muted)]">{robot === 'thinking' ? 'Thinking…' : 'Food, budget, pools and Dineout'}</p>
          </div>
          <button type="button" onClick={close} aria-label="Close chat" className="h-11 w-11 rounded-full bg-[var(--bg-subtle)] text-sm font-bold">✕</button>
        </header>
        <div className="min-h-0 flex-1">
          <StudentAssistant currentSection={currentSection} onState={setRobot} />
        </div>
      </div>
    </>
  );
}