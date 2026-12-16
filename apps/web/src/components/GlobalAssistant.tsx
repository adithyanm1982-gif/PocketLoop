'use client';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import type { ConversationContext } from '@pocketloop/shared';
import { StudentAssistant } from './StudentAssistant';
import { ASK_ASSISTANT_EVENT, useScreenInfo } from './AssistantPageContext';
import { RobotMascot, type RobotState } from './RobotMascot';

export const OPEN_POCKETLOOP_ASSISTANT_EVENT = 'pocketloop:open-assistant';

/** One persistent assistant instance shared by the launcher and dedicated AI screen. */
export function GlobalAssistant() {
  const pathname = usePathname() ?? '/';
  const router = useRouter();
  const assistantRoute = pathname === '/assistant';
  const currentSection: NonNullable<ConversationContext['currentSection']> =
    pathname.startsWith('/ask') ? 'SWIGGY'
      : pathname.startsWith('/pool') ? 'LIVE_POOL'
        : pathname.startsWith('/drop') ? 'GATE_DROP'
          : pathname.startsWith('/wallet') || pathname.startsWith('/plan') ? 'POCKET'
            : pathname.startsWith('/crew') ? 'DINEOUT'
              : assistantRoute ? 'ASSISTANT' : 'HOME';
  const [open, setOpen] = useState(false);
  const expanded = open || assistantRoute;
  const [robot, setRobot] = useState<RobotState>('idle');
  const [inputFocus, setInputFocus] = useState<'none' | 'chat' | 'page'>('none');
  const [dismissed, setDismissed] = useState<string[]>([]);
  const { suggestion } = useScreenInfo();
  const showSuggestion = !expanded && inputFocus !== 'page' && suggestion && !dismissed.includes(suggestion.id);
  const robotState: RobotState = robot === 'idle' && inputFocus === 'chat' ? 'listening' : robot;
  const dismiss = (id: string) => setDismissed((prev) => [...prev, id]);

  useEffect(() => {
    const onFocus = () => {
      const el = document.activeElement;
      if (!el?.matches('input, textarea, select')) setInputFocus('none');
      else setInputFocus(el.closest('[data-assistant]') ? 'chat' : 'page');
    };
    const later = () => setTimeout(onFocus, 0);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', later);
    };
  }, []);

  useEffect(() => {
    if (assistantRoute) setOpen(true);
  }, [assistantRoute]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_POCKETLOOP_ASSISTANT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_POCKETLOOP_ASSISTANT_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        if (assistantRoute) router.push('/');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded, assistantRoute, router]);

  const close = () => {
    setOpen(false);
    if (assistantRoute) router.push('/');
  };

  return (
    <>
      {showSuggestion && (
        <div className="absolute bottom-[calc(9.25rem+env(safe-area-inset-bottom))] right-4 z-40 flex max-w-[75%] items-center gap-1 rounded-2xl rounded-br-sm border border-swiggy-line bg-white py-1 pl-3 pr-1 shadow-lg">
          <button
            type="button"
            onClick={() => {
              dismiss(suggestion.id);
              setOpen(true);
              window.dispatchEvent(new CustomEvent(ASK_ASSISTANT_EVENT, { detail: suggestion.prompt }));
            }}
            className="py-1.5 text-left text-xs font-bold text-swiggy-ink"
          >
            {suggestion.label}
          </button>
          <button type="button" onClick={() => dismiss(suggestion.id)} aria-label="Dismiss suggestion" className="px-2 py-1.5 text-xs text-swiggy-muted">✕</button>
        </div>
      )}

      {!assistantRoute && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-label={open ? 'Close PocketLoop AI' : 'Open PocketLoop AI'}
          aria-expanded={open}
          className="absolute bottom-[calc(5.25rem+env(safe-area-inset-bottom))] right-4 z-40 inline-flex min-h-11 items-center gap-2 h-14 w-14 justify-center rounded-full bg-swiggy-orange shadow-lg transition hover:-translate-y-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-swiggy-orange"
        >
          <RobotMascot state={robotState} size={44} />
        </button>
      )}

      <div
        data-assistant
        className={assistantRoute
          ? 'absolute inset-0 z-50 flex min-h-0 flex-col bg-[#F0F0F5]'
          : `absolute inset-x-3 bottom-[calc(9.25rem+env(safe-area-inset-bottom))] z-50 max-h-[min(68%,680px)] overflow-y-auto rounded-3xl border border-swiggy-line bg-white shadow-2xl ${open ? 'block' : 'hidden'}`}
        aria-hidden={!expanded}
        role={expanded ? 'dialog' : undefined}
        aria-modal={assistantRoute ? true : undefined}
        aria-label="PocketLoop AI assistant"
      >
        {!assistantRoute && open && (
          <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] px-3 py-2">
            <RobotMascot state={robotState} />
            <button type="button" onClick={() => setOpen(false)} className="rounded-full bg-swiggy-bg px-3 py-1.5 text-xs font-bold text-swiggy-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-swiggy-orange">Minimize</button>
          </div>
        )}
        {assistantRoute && (
          <div className="flex shrink-0 items-center justify-between border-b border-black/[0.06] bg-white px-4 py-3 pt-[max(.75rem,env(safe-area-inset-top))]">
            <div>
              <p className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange-dark">Your campus companion</p>
              <h1 className="text-lg font-black text-swiggy-ink">PocketLoop AI</h1>
            </div>
            <button type="button" onClick={close} className="rounded-full bg-swiggy-bg px-3 py-2 text-xs font-bold text-swiggy-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-swiggy-orange">Close</button>
          </div>
        )}
        <div className={assistantRoute ? 'min-h-0 flex-1 overflow-y-auto p-3 pb-[max(.75rem,env(safe-area-inset-bottom))]' : 'p-2'}>
          <StudentAssistant currentSection={currentSection} onState={setRobot} />
        </div>
      </div>
    </>
  );
}
