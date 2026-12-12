'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { BadgeCheck, History, Loader2, MessageCircle, Send, Sparkles, Square, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { api, ApiError, streamSSE } from '@/lib/api';

interface Source { n: number; type: string; title: string; excerpt?: string; verified?: boolean; url?: string; injectionRemoved?: boolean }
interface Msg { role: 'user' | 'assistant'; content: string; sources?: Source[]; id?: string; grounded?: boolean; fallback?: boolean; feedback?: number; error?: string; streaming?: boolean }

export function AssistantPanel({ onClose, compact }: { onClose?: () => void; compact?: boolean }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [conv, setConv] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const history = useQuery({ queryKey: ['ai-conversations'], queryFn: () => api('/ai/conversations').then((r) => (r as any).data ?? r), enabled: showHistory });
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs]);

  const patchLast = (f: (m: Msg) => Msg) => setMsgs((xs) => xs.map((m, i) => (i === xs.length - 1 ? f(m) : m)));
  async function send(text: string) {
    if (!text.trim() || busy) return;
    setInput(''); setBusy(true);
    setMsgs((xs) => [...xs, { role: 'user', content: text }, { role: 'assistant', content: '', streaming: true }]);
    ctrl.current = new AbortController();
    try {
      for await (const { event, data } of streamSSE('/ai/assistant/chat', { message: text, conversationId: conv }, ctrl.current.signal)) {
        if (event === 'meta') setConv(data.conversationId);
        if (event === 'token') patchLast((m) => ({ ...m, content: m.content + data.text }));
        if (event === 'sources') patchLast((m) => ({ ...m, sources: data }));
        if (event === 'error') patchLast((m) => ({ ...m, error: data.message }));
        if (event === 'done') patchLast((m) => ({ ...m, id: data.messageId, grounded: data.grounded, fallback: data.fallback, streaming: false }));
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') patchLast((m) => ({ ...m, streaming: false, content: m.content + (m.content ? ' …' : ''), error: 'Stopped.' }));
      else patchLast((m) => ({ ...m, streaming: false, error: e instanceof ApiError ? e.message : 'The assistant is unavailable. Everything else in the store still works.' }));
    } finally { setBusy(false); ctrl.current = null; patchLast((m) => ({ ...m, streaming: false })); }
  }
  async function feedback(m: Msg, rating: 1 | -1) {
    if (!m.id) return;
    const correction = rating === -1 ? window.prompt('What should the correct answer be? (optional)') ?? undefined : undefined;
    await api(`/ai/messages/${m.id}/feedback`, { body: { rating, correction: correction || undefined } }).catch(() => undefined);
    setMsgs((xs) => xs.map((x) => (x === m ? { ...x, feedback: rating } : x)));
  }
  async function openConversation(id: string) {
    const r: any = await api(`/ai/conversations/${id}`);
    const d = r.data ?? r;
    setConv(id); setShowHistory(false);
    setMsgs(d.messages.map((m: any) => ({ role: m.role, content: m.content, sources: m.sources, id: m.id, grounded: m.grounded, feedback: m.feedback })));
  }
  return (
    <div className={clsx('flex flex-col overflow-hidden bg-white', compact ? 'h-full' : 'h-[620px] max-h-[80vh] w-[min(94vw,420px)] rounded-2xl shadow-lift ring-1 ring-black/5')}>
      <div className="emerald-surface flex items-center gap-3 px-4 py-3.5 text-white">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-white/10"><Sparkles className="h-4 w-4 text-gold-300" /></span>
        <div className="flex-1"><p className="text-sm font-semibold">MarketSphere Assistant</p><p className="text-[11px] text-white/60">Answers cite store policies & your orders</p></div>
        <button onClick={() => setShowHistory((s) => !s)} aria-label="Conversation history" className="rounded-lg p-2 hover:bg-white/10"><History className="h-4 w-4" /></button>
        {onClose && <button onClick={onClose} aria-label="Close assistant" className="rounded-lg p-2 hover:bg-white/10"><X className="h-4 w-4" /></button>}
      </div>
      {showHistory ? (
        <div className="flex-1 overflow-y-auto p-3">
          <button className="mb-2 w-full rounded-xl border border-dashed border-emerald-700/30 py-2 text-sm font-semibold text-emerald-800" onClick={() => { setMsgs([]); setConv(undefined); setShowHistory(false); }}>New conversation</button>
          {history.isLoading && <Loader2 className="mx-auto mt-6 h-5 w-5 animate-spin text-emerald-800" />}
          {(history.data ?? []).map((c: any) => <button key={c.id} onClick={() => openConversation(c.id)} className="block w-full truncate rounded-lg px-3 py-2 text-left text-sm hover:bg-ivory">{c.title}</button>)}
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto bg-ivory/40 p-4" aria-live="polite">
          {msgs.length === 0 && (
            <div className="space-y-2 pt-2">
              <p className="text-sm text-charcoal-400">Ask about orders, shipping or returns. Try:</p>
              {['How long do I have to return an item?', 'When is shipping free?', 'Can I use two coupons on one order?'].map((s) => <button key={s} onClick={() => send(s)} className="block w-full rounded-xl bg-white px-3 py-2 text-left text-sm shadow-soft hover:ring-1 hover:ring-gold-500">{s}</button>)}
            </div>)}
          {msgs.map((m, i) => (
            <div key={i} className={clsx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
              <div className={clsx('max-w-[88%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed', m.role === 'user' ? 'bg-emerald-800 text-white' : 'bg-white shadow-soft')}>
                <p className="whitespace-pre-wrap">{m.content || (m.streaming && <span className="inline-flex items-center gap-2 text-charcoal-400"><Loader2 className="h-3.5 w-3.5 animate-spin" />Searching records…</span>)}</p>
                {m.error && <p className="mt-2 text-xs font-medium text-danger">{m.error}</p>}
                {m.sources && m.sources.length > 0 && (
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer font-semibold text-emerald-800">{m.sources.length} source{m.sources.length > 1 ? 's' : ''} used</summary>
                    <ul className="mt-2 space-y-1.5">{m.sources.map((s) => <li key={s.n} className="rounded-lg bg-ivory px-2 py-1.5"><span className="font-semibold">[{s.n}] {s.title}</span>{s.verified && <BadgeCheck className="ml-1 inline h-3.5 w-3.5 text-success" aria-label="Verified record" />}<p className="mt-0.5 line-clamp-2 text-charcoal-400">{s.excerpt}</p></li>)}</ul>
                  </details>)}
                {m.role === 'assistant' && !m.streaming && m.id && (
                  <div className="mt-2 flex items-center gap-2 border-t border-ivory-200 pt-2 text-[11px] text-charcoal-400">
                    <span className="flex-1">{m.fallback ? 'Fallback: sources only' : m.grounded ? 'AI-generated · cited' : 'AI-generated'}</span>
                    <button aria-label="Helpful" onClick={() => feedback(m, 1)} className={clsx('rounded p-1 hover:bg-ivory', m.feedback === 1 && 'text-success')}><ThumbsUp className="h-3.5 w-3.5" /></button>
                    <button aria-label="Not helpful — suggest a correction" onClick={() => feedback(m, -1)} className={clsx('rounded p-1 hover:bg-ivory', m.feedback === -1 && 'text-danger')}><ThumbsDown className="h-3.5 w-3.5" /></button>
                  </div>)}
              </div>
            </div>))}
          <div ref={end} />
        </div>)}
      <form className="flex items-center gap-2 border-t border-ivory-200 p-3" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <input value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} placeholder="Ask about an order (e.g. MS-100013)…" aria-label="Message the assistant" className="input rounded-full" />
        {busy ? <button type="button" onClick={() => ctrl.current?.abort()} aria-label="Stop generating" className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-charcoal text-white"><Square className="h-3.5 w-3.5" /></button>
          : <button type="submit" aria-label="Send" disabled={!input.trim()} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-emerald-800 text-white disabled:opacity-40"><Send className="h-4 w-4" /></button>}
      </form>
    </div>);
}

export function AssistantLauncher() {
  const [open, setOpen] = useState(false);
  return (
    <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-3">
      {open && <AssistantPanel onClose={() => setOpen(false)} />}
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={open ? 'Close assistant' : 'Open assistant'}
        className="group flex items-center gap-2 rounded-full bg-emerald-800 py-3 pl-4 pr-5 text-sm font-semibold text-white shadow-lift ring-1 ring-gold-500/40 transition hover:bg-emerald-900">
        <MessageCircle className="h-5 w-5 text-gold-300" />{open ? 'Close' : 'Ask MarketSphere'}
      </button>
    </div>);
}
