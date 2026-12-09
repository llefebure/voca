'use client'

import * as React from 'react'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, type UIMessage } from 'ai'
import {
  ArrowUpIcon,
  ChevronRightIcon,
  SquareIcon,
  Volume2Icon,
  VolumeXIcon,
} from 'lucide-react'

import { neon } from '@/lib/neon'
import { languageName } from '@/lib/languages'
import { BACKEND_URL } from '@/lib/api'
import type { ChatDataTypes } from '@/lib/panel-events'
import { useSpeech } from '@/lib/use-speech'
import { Markdown } from '@/components/markdown'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group'
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageHeader,
} from '@/components/ui/message'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { toast } from '@/components/ui/toast'

type OnboardingUIMessage = UIMessage<unknown, ChatDataTypes>

const TUTOR_AVATAR = (
  <Avatar className="size-8">
    <AvatarFallback>V</AvatarFallback>
  </Avatar>
)

/**
 * The guided onboarding conversation, rendered inside its own modal (on
 * /onboarding) so it reads as distinct from the regular chats. Text-only —
 * the onboarding agent has no panel tools: bubbles come from the transcript
 * restore plus streaming replies through the shared /api/chat proxy; the
 * backend routes the session to the onboarding agent by session kind.
 *
 * The agent's conclusion streams an `onboarding_complete` data part, which
 * swaps the composer for an explicit "Start chatting" button — the move to the
 * regular chat happens only on that click, and the farewell stays on screen
 * until then.
 */
export function OnboardingChat({
  sessionId,
  language,
  onDone,
}: {
  sessionId: string
  language: string
  onDone: () => void
}) {
  const { muted, toggleMuted, speakingId, speak, stop } = useSpeech()
  const [input, setInput] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const lastSpokenRef = React.useRef<string | null>(null)
  // The restore effect reads `speak` without depending on it: a fresh speak
  // identity (a mute toggle) must not re-run the restore or re-speak the
  // opener. Ref-write lives in an effect (refs are not writable during render).
  const speakRef = React.useRef(speak)
  React.useEffect(() => {
    speakRef.current = speak
  }, [speak])
  // Synchronous guard for Enter-key double submits: state alone can lag one render.
  const submittingRef = React.useRef(false)

  const transport = React.useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/chat',
        // Same request shape as the main chat: a fresh auth header per request
        // and the fixed onboarding session id merged into the body.
        prepareSendMessagesRequest: async ({ messages, body }) => {
          const { data } = await neon.auth.getSession()
          const session = data?.session ?? null
          if (!session?.token) {
            throw new Error('Your session has expired. Please sign in again.')
          }
          const options = (body ?? {}) as { sessionId?: string }
          return {
            body: { messages: messages as OnboardingUIMessage[], sessionId: options.sessionId },
            headers: { Authorization: `Bearer ${session.token}` },
          }
        },
      }),
    [],
  )

  const { messages, sendMessage, status, setMessages } = useChat<OnboardingUIMessage>({
    transport,
    onError: (error) => {
      toast({ title: 'Chat error', description: error.message, type: 'error' })
    },
  })

  const streaming = status === 'streaming' || status === 'submitted'

  // Restore the conversation (rejoin, reload): the opener written server-side
  // at session creation plus any earlier turns replay first.
  const [concludedEarlier, setConcludedEarlier] = React.useState(false)
  React.useEffect(() => {
    if (!sessionId) return
    let cancelled = false
    void (async () => {
      try {
        const { data: transcript } = await neon
          .from('transcripts')
          .select('speaker, text, payload')
          .eq('session_id', sessionId)
          .order('created_at')
        if (cancelled) return
        const restored: OnboardingUIMessage[] = []
        for (const [index, line] of (transcript ?? []).entries()) {
          const payload = (line as { payload?: { kind?: string } }).payload
          if (payload?.kind) {
            // A conclusion recorded in an earlier visit arms the handoff.
            if (payload.kind === 'onboarding_complete') setConcludedEarlier(true)
            continue
          }
          restored.push({
            id: `restored-${index}`,
            role: line.speaker === 'user' ? 'user' : 'assistant',
            parts: [{ type: 'text', text: line.text }],
          })
        }
        setMessages(restored)
        const last = restored[restored.length - 1]
        lastSpokenRef.current = last?.id ?? null // replays of history stay silent
        // Except the opener itself: a fresh greeting (the transcript is just
        // the server-written opener, no learner turn yet) is the one message
        // the learner hasn't heard — speak it; longer restorations are history.
        if (last && restored.length === 1 && last.role === 'assistant') {
          const text = last.parts
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
          if (text.trim()) void speakRef.current(last.id, text, 'en')
        }
      } catch (error) {
        // A failed restore must not lock the learner out: the empty thread
        // still streams — the backend holds the authoritative transcript.
        if (!cancelled) console.error('Onboarding restore failed:', error)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [sessionId, setMessages])

  // The onboarding agent's conclusion (its finish tool stamps onboarded_at
  // server-side and streams the event): arms the handoff — derived, not a
  // second effect, so it lands the same render the event arrives in.
  const streamConcluded = messages.some((message) =>
    message.parts.some((part) => part.type === 'data-onboarding_complete'),
  )
  const handoffArmed = streamConcluded || concludedEarlier

  async function handleSubmit(event?: React.FormEvent) {
    event?.preventDefault()
    if (submittingRef.current) return
    const text = input.trim()
    if (!text || status !== 'ready' || handoffArmed) return
    submittingRef.current = true
    setSubmitting(true)
    setInput('')
    try {
      await sendMessage({ text }, { body: { sessionId } })
    } catch (error) {
      toast({
        title: 'Chat error',
        description: error instanceof Error ? error.message : 'Failed to send',
        type: 'error',
      })
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  // Speak each reply once it has finished streaming (same rule as the main chat).
  // The guided conversation is in English (the interface language), so it is
  // spoken with an English voice — `en` skips the target-language voice on
  // purpose (lib/languages.ts).
  React.useEffect(() => {
    if (muted || status !== 'ready') return
    const last = messages[messages.length - 1]
    if (!last || last.role !== 'assistant') return
    if (lastSpokenRef.current === last.id) return
    const text = last.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
    if (!text.trim()) return
    lastSpokenRef.current = last.id
    void speak(last.id, text, 'en')
  }, [messages, muted, speak, status])

  // Text-only rendering: every message is its bubbles, grouped per message.
  type TextPart = Extract<OnboardingUIMessage['parts'][number], { type: 'text' }>
  const groups = [] as { message: OnboardingUIMessage; parts: TextPart[] }[]
  for (const message of messages) {
    const parts = message.parts.filter(
      (part): part is Extract<OnboardingUIMessage['parts'][number], { type: 'text' }> =>
        part.type === 'text' && part.text.trim() !== '',
    )
    if (parts.length) groups.push({ message, parts })
  }
  const rendered = groups.map((group, groupIndex) => {
    const isUser = group.message.role === 'user'
    return (
      <MessageScrollerItem
        key={`msg-${group.message.id}`}
        messageId={group.message.id}
        scrollAnchor={groupIndex === groups.length - 1 && isUser}
      >
        <Message align={isUser ? 'end' : 'start'}>
          {!isUser && <MessageAvatar>{TUTOR_AVATAR}</MessageAvatar>}
          <MessageContent>
            {!isUser && <MessageHeader>Voca</MessageHeader>}
            <div className="flex flex-col items-start gap-2">
              {group.parts.map((part, partIndex) => (
                <Bubble key={partIndex} variant={isUser ? 'default' : 'muted'} align={isUser ? 'end' : 'start'}>
                  <BubbleContent>
                    {isUser ? part.text : <Markdown>{part.text}</Markdown>}
                  </BubbleContent>
                </Bubble>
              ))}
            </div>
          </MessageContent>
        </Message>
      </MessageScrollerItem>
    )
  })

  // The conclusion stays visible; the composer swaps for the handoff. The
  // click calls /sessions/end as an idempotent backup — the agent's finish
  // tool normally completes onboarding already (stamp + pointer), and a
  // missed conclusion must not strand the learner outside the app.
  const handleStartChatting = React.useCallback(async () => {
    try {
      const { data } = await neon.auth.getSession()
      const session = data?.session ?? null
      await fetch(`${BACKEND_URL}/sessions/end`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session?.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ session_id: sessionId }),
      })
    } catch {
      // The handoff never blocks on the backup; state self-heals via '/'.
    }
    onDone()
  }, [sessionId, onDone])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col px-6">
        <MessageScrollerProvider autoScroll>
          <MessageScroller>
            <MessageScrollerViewport>
              <MessageScrollerContent className="gap-6 py-4">
                {rendered}
                {(status === 'submitted' || status === 'streaming') && (
                  <MessageScrollerItem messageId="thinking">
                    <Message align="start">
                      <MessageAvatar>{TUTOR_AVATAR}</MessageAvatar>
                      <MessageContent>
                        <MessageHeader>Voca</MessageHeader>
                        <Bubble variant="muted" align="start">
                          <BubbleContent>
                            <span className="shimmer">Thinking…</span>
                          </BubbleContent>
                        </Bubble>
                      </MessageContent>
                    </Message>
                  </MessageScrollerItem>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        </MessageScrollerProvider>
      </div>

      {/* The conclusion stays visible; the composer swaps for the handoff. */}
      {handoffArmed ? (
        <div className="flex flex-col gap-2 border-t bg-primary/5 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm font-semibold">You&rsquo;re all set!</p>
          <Button
            onClick={() => void handleStartChatting()}
            disabled={streaming || submitting}
            className="shrink-0"
          >
            Start chatting <ChevronRightIcon className="ml-1 h-4 w-4" />
          </Button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="border-t px-6 pt-3 pb-5">
          <InputGroup className="h-auto min-h-14 flex-col py-1">
            <InputGroupTextarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  handleSubmit()
                }
              }}
              placeholder={`Type in ${languageName(language)} or in English…`}
              aria-label="Message"
              className="min-h-7"
              rows={1}
            />
            <InputGroupAddon align="block-end" className="justify-end">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <InputGroupButton
                      variant="ghost"
                      size="icon-sm"
                      onClick={toggleMuted}
                      aria-label={muted ? 'Speech is muted' : 'Speech is on'}
                    >
                      {muted ? <VolumeXIcon /> : <Volume2Icon />}
                    </InputGroupButton>
                  }
                />
                <TooltipContent>{muted ? 'Speech is muted' : 'Speech is on'}</TooltipContent>
              </Tooltip>
              {speakingId && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <InputGroupButton
                        variant="ghost"
                        size="icon-sm"
                        onClick={stop}
                        aria-label="Stop speaking"
                      >
                        <SquareIcon />
                      </InputGroupButton>
                    }
                  />
                  <TooltipContent>Stop speaking</TooltipContent>
                </Tooltip>
              )}
              <InputGroupButton
                variant="default"
                onClick={() => handleSubmit()}
                disabled={!input.trim() || status !== 'ready' || submitting}
              >
                {streaming || submitting ? <Spinner /> : <ArrowUpIcon />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </form>
      )}
    </div>
  )
}
