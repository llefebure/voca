'use client'

import { ChevronDownIcon } from 'lucide-react'

import { languageName, voicesFor } from '@/lib/languages'
import { useVoicePref } from '@/lib/voice-pref'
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
 * Speech-voice picker for the chat composer: a small dropdown beside the
 * mute toggle, labelled with the current voice for the active language.
 * Choices are the language's native voices (lib/languages.ts); the pick
 * persists per language in localStorage (lib/voice-pref.ts) and applies to
 * every speak path through /api/tts.
 */
export function VoicePicker({ lang }: { lang: string }) {
  const { voice, setVoice } = useVoicePref(lang)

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
          <DropdownMenuRadioGroup value={voice} onValueChange={(value) => setVoice(String(value))}>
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
