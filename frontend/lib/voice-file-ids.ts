// Canonical voice name → phonon-voices file id. The ids come from the public
// `gradium/phonon-voices` catalog on Hugging Face (voices.jsonl, cross-checked
// 0-mismatch against these names); they build the stable voice resolve URLs
// (VOICE_URL_BASE + "/voices/" + id + ".safetensors", cached by URL in the
// browser's Cache API — see lib/phonon-tts.ts). Coverage: every voice in the
// picker catalogs (VOICES_BY_LANGUAGE in lib/languages.ts — 25 es + 15 fr)
// plus Zoey, the default English voice (speech-only 'en' entry), 41 total.

export const VOICE_URL_BASE = 'https://huggingface.co/gradium/phonon-voices/resolve/main'

export const VOICE_FILE_IDS: Record<string, string> = {
  'Alba': 'u2UscyAnHilpiwmf',
  'Aldo': 'ax7dW1XB0eiMfHgO',
  'Alicia': '4701YgRXjkBcg6sL',
  'Azucena': 'KJpIQlbYrZPA4aLq',
  'Borja': 'tIjCgP8v3RY8UpgM',
  'Candela': 'c9wqBDmQiBie5q6Y',
  'Celia': 'rmLBOdHrfkFym9MM',
  'Danae': 'evfxKSxpDIhmsNoq',
  'Guillermo': 'FaLVVqpFQcDOtq45',
  'Iker': 't-_TS1e-0GzDAX02',
  'Izan': 'Ejb29qHnSOK0cIHY',
  'Jimena': 'qG5BXOJYrKEnXLIX',
  'Lalo': 'F05gqkzX7WhKVpSL',
  'Leonel': 'BkuASiOJRrJEB5qA',
  'Lucía-Sol': '3p0eIGbkmny71GlA',
  'Marcos': 'jvPx8j8zLGQ3utZz',
  'Nerea': 'EQcQFGkYfMn5YJgx',
  'Nico': 'PwgPEaweQILZdGc4',
  'Noa': 'b6FvJAiokjdqIti4',
  'Nuno': 'fghJGlv90qu8OJ36',
  'Rebeca': 'Sx8m6WdXBG06zwZT',
  'Regina': 's58clrg2fe0MO7Y-',
  'Ulises': 'G5HLUsQd659UtRe7',
  'Ximena': 'VDwnGxAo68C8U8vC',
  'Yael': 'ALczEazoF4n6PmGl',
  'Arnaud': 'aXMVwiUhITMrwPzd',
  'Augustin': 'Tek4tJXiX6_yvXq7',
  'Baptiste': 'rqqeErpASHVQXHDd',
  'Coralie': 'ZeSg853xFACESHHI',
  'Hélène': 'Vvakv7iWZCUrBooR',
  'Jules': 'YKeBw3OV1RgpdhLh',
  'Lilou': '4iKxBtHBRzr1YOph',
  'Lucien': 'LIv4NaG8ay4Mhqtd',
  'Marius': 'biuhvu17TxVKOcyy',
  'Maëlys': 's048cR1l2Jmu4k3B',
  'Ninon': 'qtPlUYAZ4EJDuWMm',
  'Noémie': 'FXxJ9mANRq6BCTX5',
  'Orianne': 'TUk4X11S6UytB3G6',
  'Solène': 'YhIHaAfQ0cQPDV9R',
  'Tiphaine': '0fvH6XAKvA748v2v',
  'Zoey': 'NbpkqMVS3CJeq2j8',
}
