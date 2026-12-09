'use client'

import { ChevronDownIcon } from 'lucide-react'

import { languageName, previewLine, voicesFor } from '@/lib/languages'
import { useVoicePref } from '@/lib/voice-pref'
import { useSpeech } from '@/lib/use-speech'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { InputGroupButton } from '@/components/ui/input-group'

/**
 * Speech-voice picker for the chat top bar (beside "New session"): a small
 * dropdown labelled with the current voice for the active language. Choices
 * are the language's native voices (lib/languages.ts); picking one previews
 * it with a canned intro line and persists per language in localStorage
 * (lib/voice-pref.ts). Every speak path uses the pick via the browser speech
 * engine (lib/phonon-tts.ts; the pick is lazy-fetched from its public
 * Hugging Face voice file on first use).
 */
export function VoicePicker({ lang }: { lang: string }) {
  const { voice, setVoice } = useVoicePref(lang)
  const { speak } = useSpeech()

  const pickVoice = (name: string) => {
    setVoice(name)
    // Preview: a canned intro line in the language, spoken by the picked voice
    // (forced — explicit user intent plays even while tutor speech is muted).
    void speak('voice-preview', previewLine(lang), lang, { voice: name, force: true })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <InputGroupButton
            variant="ghost"
            size="sm"
            aria-label={`Speech voice — ${voice} (currently selected, change with the menu)`}
          >
            {voice}
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-50" />
          </InputGroupButton>
        }
      />
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          {/* GroupLabel requires a Group ancestor (Base UI contract). */}
          <DropdownMenuLabel>{languageName(lang)} voices</DropdownMenuLabel>
          {/* One voice at a time — Base UI's RadioGroup selection event is
              onValueChange (Radix's onSelect does not exist in Base UI, see
              the sidebar's menu for the same pitfall fixed). */}
          <DropdownMenuRadioGroup value={voice} onValueChange={(value) => pickVoice(String(value))}>
            {voicesFor(lang).map((name) => (
              <DropdownMenuRadioItem key={name} value={name}>
                {name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
